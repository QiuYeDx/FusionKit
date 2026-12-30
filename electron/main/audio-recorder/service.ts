import { lstat, rename, rm, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { publishExclusive } from '../fs/publish-exclusive';
import { recordingIdentity } from './ownership';
import { deliver, resumeDelivery } from './delivery';
import { Stems, mixBlock, assetDirectory, assetPath, repairPair, recoverMix, clearSpools, type Pair } from './dual';
import { INPUT_TEST_MS, roles, type Role, type InputDevice } from '../../../src/audio-recorder/contract';
import {
  CAPTURE_BIT_DEPTH, DEFAULT_BITRATE_KBPS, MAX_MARKS, RECORDER_LIMITS, type AutoStopReason, type CaptureSpec, type LevelEvent, type OutputDirectorySummary, type RecorderErrorCode, type RecorderPhase, type RecorderSnapshot,
  type RecordingFormat, type RecordingItem, type RecordingStatus, type ShortcutsState, type StartRequest,
} from '../../../src/audio-recorder/contract';
import { FinalizeError, recordingExtension, partialFileName, type FinalizeJob, type FinalizeResult } from './finalize';
import { AUDIBLE_PEAK, convertBlock, measureBlock, Timeline, type PcmBlock } from './pcm';
import { SESSION_FORMAT, SourceStartError, type PcmFrameSource, type SourceEndReason, type SourceFormat, type SourceStart } from './source';
import { repairSpoolFile, Spool } from './spool';
import type { Journal, SessionStore } from './store';
import { BYTES_PER_SAMPLE, floatToPcm16, framesToMs, WAV_HEADER_BYTES } from './wav';

/**
 * The recorder's session: one recording at a time, plus the background saves of earlier ones
 * (design §5, §7). It owns the state machine and everything that must stay true across a source
 * hiccup: the file is as long as the wall clock (`Timeline`), pausing removes time, a source that
 * ends is restarted before the recording gives up, and whatever happens the audio already written
 * is kept (design D-4). It knows nothing about Electron; `host.ts` and `index.ts` plug that in.
 */

export class RecorderError extends Error {
  constructor(readonly code: RecorderErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RecorderError';
  }
}

export interface RecorderDependencies {
  source: PcmFrameSource;
  store: SessionStore;
  finalizer: { run(job: FinalizeJob): Promise<FinalizeResult> };
  /** What can be saved here; default: everything. */
  formats?: readonly RecordingFormat[];
  /** Where recordings are published now. */
  outputDirectory: () => { path: string; isDefault: boolean };
  /** `powerSaveBlocker`-like; the id is passed back to `stop`. */
  power: { start(): number; stop(id: number): void };
  /** Silences this application, where the capture cannot leave its sound out (macOS); default: it can. */
  muteApp?: (muted: boolean) => void;
  /** The global shortcuts as they stand now (they live outside the session). */
  shortcuts: () => ShortcutsState;
  /** A monotonic clock in ms. */
  now: () => number;
  /** Wall-clock time, for the file name and `createdAt`. */
  epoch: () => number;
  freeDiskBytes: (directory: string) => Promise<number | null>;
  newId: () => string;
  sleep: (milliseconds: number) => Promise<void>;
  /** Default `SERVICE_POLICY.heartbeatMs`; tests shorten it. */
  heartbeatMs?: number;
  /** A host may enforce smaller parts than the format limit. */
  maxPartFrames?: number;
  emit: (snapshot: RecorderSnapshot) => void;
  emitLevel: (level: LevelEvent) => void;
  log: (message: string, error?: unknown) => void;
}

export const SERVICE_POLICY = Object.freeze({
  /** The spool header, the journal and the disk are looked after this often while recording. */
  heartbeatMs: 5_000,
  levelIntervalMs: 66,
  /** Marks closer than this are one. */
  markGapMs: 300,
  /** After the source ends: tries to bring it back before the recording stops with what it has. */
  restartAttempts: 3,
  restartDelayMs: 500,
  /** Shorter than this nothing is saved: it was a mis-click. */
  minimumDurationMs: 300,
  /** Waiting for the first sound, this much from before it is kept, so its beginning is not cut. */
  preRollMs: 300,
  /** A recording ended by quiet keeps this much of it. */
  quietTailMs: 1_000,
  /** A silence pad is written in pieces of this many frames. */
  padChunkFrames: SESSION_FORMAT.sampleRate,
});

interface InputTest {
  label: string; since: number; timer?: ReturnType<typeof setTimeout>; onEnd?: () => void;
  mix?: StartRequest['mix']; excludeOwnAudio: boolean;
}

type Volume = { id: string; spool: Spool; stems?: Stems; journal: Journal };
interface ActiveRecording {
  offset: number;
  volumes?: { base: string; number: number; limit: number; preparing?: Promise<void>; next?: Volume; failed?: boolean; closing: Promise<void> };
  id: string;
  journal: Journal;
  spool: Spool;
  stems?: Stems;
  sequence?: number;
  sequenced?: boolean;
  timeline: Timeline;
  request: StartRequest;
  /** What is written down: the session's rate, in the channels the request asked for. */
  format: SourceFormat;
  /** Blocks heard while waiting for the first sound; null once the recording writes. */
  preRoll: { samples: Float32Array; at: number; pair?: Pair }[] | null;
  /** Something audible has been written, and where it last was (in frames). */
  heard: boolean;
  audibleFrames: number;
  autoStop: AutoStopReason | null;
  powerId: number | null;
  restarting: boolean;
  /** A default input is pinned to its resolved endpoint for all retries. */
  inputId?: string;
  frameLimit: number;
  heartbeat: ReturnType<typeof setInterval> | null;
  lastAudibleAt: number;
  lastLevelAt: number;
  warning: RecorderErrorCode | null;
}

const UNSAFE_NAME = /[<>:"/\\|?*\u0000-\u001f]/g;
/** What the user typed as a file name every system takes; empty if nothing is left of it. */
export function givenName(text: string): string {
  const clean = Array.from(text.normalize('NFC').replace(UNSAFE_NAME, ' ').replace(/\s+/g, ' ').trim());
  while (Buffer.byteLength(clean.join('')) > 200) clean.pop();
  // Windows takes neither a dot at the end nor the names of its old devices; a dot in front hides the file.
  const name = clean.join('').replace(/^\.+/, '').replace(/[. ]+$/, '').trim();
  return /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name) ? '_' + name : name;
}
const inode = (file: string) => lstat(file, { bigint: true }).then(info => info.dev + '/' + info.ino, error => {
  if (error.code === 'ENOENT') return null;
  throw error;
});
/** Renames one saved file inside its folder and returns its new identity. Another file of that name stays, unless it is this one in other letters. */
export async function renamePublished(file: string, target: string, identity: string): Promise<string> {
  const taken = await inode(target);
  const same = taken !== null && file.toLowerCase() === target.toLowerCase() && await inode(file) === taken;
  if (taken && !same) throw new RecorderError('name_taken', 'The name is taken.');
  if (!same) await move(file, target, identity);
  else {
    if (await recordingIdentity(file) !== identity) throw new RecorderError('file_changed', 'Recording changed before rename.');
    await rename(file, target);
  }
  return recordingIdentity(target);
}
/** Creating a link changes ctime. A copy leaves the original identity intact. */
async function move(from: string, to: string, expected: string) {
  const stable = await recordingIdentity(from, false, 'link');
  if (await recordingIdentity(from) !== expected) throw new RecorderError('file_changed', 'Recording changed before rename.');
  const { method } = await publishExclusive(from, to);
  const destination = await recordingIdentity(to);
  const matches = method === 'linked'
    ? await recordingIdentity(to, false, 'link') === stable
    : await recordingIdentity(to, false, 'content') === await recordingIdentity(from, false, 'content');
  if (!matches) throw new RecorderError('file_changed', 'Recording changed while renaming.');
  try {
    const original = method === 'linked' ? await recordingIdentity(from, false, 'link') === stable : await recordingIdentity(from) === expected;
    if (!original || await recordingIdentity(to) !== destination) throw new RecorderError('file_changed', 'Recording changed while renaming.');
    await unlink(from);
  } catch (error) {
    if (await recordingIdentity(to).catch(() => null) === destination) await unlink(to).catch(() => undefined);
    throw error;
  }
}
const pad2 = (value: number) => String(value).padStart(2, '0');

/** `Recording 2026-12-12 16.45.12`; the prefix is cleaned, the time is local and has no colons. */
export function recordingBaseName(prefix: string, epochMs: number): string {
  const date = new Date(epochMs);
  const stamp = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}.${pad2(date.getMinutes())}.${pad2(date.getSeconds())}`;
  const cleaned = prefix.replace(UNSAFE_NAME, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim() || 'Recording';
  return `${cleaned} ${stamp}`;
}

const captureOf = (journal: Journal): CaptureSpec => ({
  sampleRate: journal.sampleRate, channels: journal.channels, bitDepth: CAPTURE_BIT_DEPTH,
  sourceSampleRate: journal.sourceSampleRate ?? null, sourceChannels: journal.sourceChannels ?? null,
});

const STATUS_OF: Record<Journal['state'], RecordingStatus> = {
  recording: 'encoding', finalizing: 'encoding', failed: 'failed', interrupted: 'interrupted', published: 'done',
};

const newestFirst = (a: Journal, b: Journal) => (b.savedAt ?? b.createdAt) - (a.savedAt ?? a.createdAt);

export class RecorderService {
  readonly #deps: RecorderDependencies;
  readonly #journals = new Map<string, Journal>();
  readonly #fileAvailable = new Map<string, boolean>();
  readonly #trashing = new Set<string>();
  #phase: RecorderPhase = 'idle';
  #active: ActiveRecording | null = null;
  #starting: Promise<void> | null = null;
  #stopping: Promise<void> | null = null;
  /** A stop or discard was asked while the recording was still starting. */
  #startAbort?: AbortController;
  #lowDisk = false;
  #appMuted = false;
  #revision = 0;
  #saving: Promise<void> = Promise.resolve();
  #saveAbort = new AbortController();
  #disposed = false;
  #listing?: Promise<InputDevice[]>;
  #test?: InputTest;
  #testEnded = false;

  constructor(dependencies: RecorderDependencies) {
    this.#deps = dependencies;
    dependencies.source.setBlockListener(block => this.#onBlock(block));
    dependencies.source.setEndListener(reason => { void this.#onSourceEnded(reason); });
  }

  // ── Startup ────────────────────────────────────────────────────────────────────────────────

  /** Recover from the actual PCM length. A failed read is never evidence that audio is empty. */
  async initialize(): Promise<void> {
    const { store } = this.#deps;
    const ids = await store.list().catch(error => {
      this.#deps.log('Recording history is temporarily unavailable.', error);
      return [];
    });
    for (const id of ids) {
      let journal: Journal | null = null;
      try {
        journal = await store.read(id);
        if (journal?.state === 'published') {
          this.#journals.set(id, journal.cleanupPending ? await this.#finishCleanup(journal) : journal);
          continue;
        }
        if (!journal) {
          const raw = await Promise.all(['system.wav', 'input.wav'].map(name =>
            lstat(path.join(store.directory(id), name)).catch(error => {
              if (error.code !== 'ENOENT') throw error;
              return null;
            })));
          const survivor = raw.find(file => file?.isFile() && file.size > WAV_HEADER_BYTES);
          if (survivor) {
            const createdAt = Math.floor(survivor.mtimeMs);
            const policy = await store.readPolicy(id);
            journal = { version: 1, id, state: 'interrupted', createdAt, format: 'wav', bitrateKbps: DEFAULT_BITRATE_KBPS,
              ...SESSION_FORMAT, durationMs: 0, baseName: recordingBaseName('Recording', createdAt),
              outputDirectory: this.#deps.outputDirectory().path, publishedPath: null, sizeBytes: null, failure: null, warning: null,
              needsMixChoice: !policy, mix: policy ?? { system: 50, input: 50, keepTracks: false } };
          }
        }
        if (journal?.delivery && await this.#resumeDelivery(journal)) continue;
        if (journal?.mix) {
          if (journal.reservedPart && journal.state === 'recording') {
            // A crash may leave a prepared volume. Only discard a proven empty set.
            const spools = await Promise.all([store.audioPath(id), ...roles.map(role => path.join(store.directory(id), role + '.wav'))]
              .map(file => lstat(file).catch(error => {
                if (error.code !== 'ENOENT') throw error;
                return null;
              })));
            if (spools.every(stat => stat?.isFile() && stat.size === WAV_HEADER_BYTES)) {
              await store.remove(id);
              continue;
            }
            delete journal.reservedPart;
          }
          const next = await repairPair(store, journal);
          next.state = journal.state === 'failed' ? 'failed' : 'interrupted';
          this.#journals.set(id, next);
          await store.write(next);
          await this.#removePartial(next);
          continue;
        }
        const file = store.audioPath(id);
        const info = await lstat(file).catch(error => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        if (info && !info.isFile()) continue;
        if (!info && journal) throw new Error('The recording spool is unavailable.');
        if (!info || info.size <= WAV_HEADER_BYTES) {
          await store.remove(id);
          continue;
        }
        // A complete spool can outlive both journal copies. Offer its original PCM as WAV.
        if (!journal) {
          const createdAt = Math.floor(info.mtimeMs);
          journal = {
            version: 1, id, state: 'interrupted', createdAt, format: 'wav', bitrateKbps: DEFAULT_BITRATE_KBPS,
            ...SESSION_FORMAT, durationMs: 0, baseName: recordingBaseName('Recording', createdAt),
            outputDirectory: this.#deps.outputDirectory().path, publishedPath: null, sizeBytes: null, failure: null, warning: null,
          };
        }
        const repaired = await repairSpoolFile(file);
        if (!repaired?.dataBytes) throw new Error('Cannot read the recording header.');
        const next: Journal = {
          ...journal, state: journal.state === 'failed' ? 'failed' : 'interrupted',
          durationMs: repaired.durationMs, ...repaired.format,
        };
        this.#journals.set(id, next);
        await store.write(next).catch(error => this.#deps.log('The recovered journal could not be written.', error));
        await this.#removePartial(next);
      } catch (error) {
        if (journal) this.#journals.set(id, { ...journal, state: 'failed', failure: 'recovery_failed' });
        this.#deps.log('A recording left by an earlier run could not be read.', error);
      }
    }
    await this.#trimHistory();
    await this.refreshAvailability();
    this.#publish();
  }

  async #removePartial(journal: Journal) {
    await rm(path.join(journal.outputDirectory, partialFileName(journal.id)), { force: true }).catch(() => undefined);
  }

  /** Looks up which published files still exist; the list shows the others as gone. */
  async refreshAvailability(): Promise<void> {
    for (const journal of this.#journals.values()) {
      if (journal.state !== 'published' || !journal.publishedPath) continue;
      const found = await stat(journal.publishedPath).then(value => value.isFile(), () => false);
      this.#fileAvailable.set(journal.id, found);
    }
  }

  // ── Snapshot ───────────────────────────────────────────────────────────────────────────────

  snapshot(): RecorderSnapshot {
    const directory = this.#deps.outputDirectory();
    const output: OutputDirectorySummary = { displayName: path.basename(directory.path) || directory.path, isDefault: directory.isDefault };
    const activeId = this.#active?.id ?? null;
    // Only completed entries are subject to the history limit (#trimHistory).
    const recordings = [...this.#journals.values()]
      .filter(journal => journal.id !== activeId)
      .sort((a, b) => Number(a.state === 'published') - Number(b.state === 'published') || newestFirst(a, b))
      .map(journal => this.#item(journal));
    return {
      mix: this.#test?.mix ?? this.#active?.request.mix,
      ...(this.#testEnded && { testEnded: true }),
      testingInput: !!this.#test,
      activeMarks: this.#active?.journal.marks,
      partNumber: this.#active?.volumes?.number,
      inputLabel: this.#test?.label ?? this.#active?.journal.inputLabel,
      revision: this.#revision,
      phase: this.#phase,
      activeId,
      activeFormat: this.#active?.request.format ?? null,
      activeCapture: this.#phase === 'recording' || this.#phase === 'paused' ? this.#active ? captureOf(this.#active.journal) : null : null,
      waitingForSound: this.#active !== null && this.#active.preRoll !== null && (this.#phase === 'recording' || this.#phase === 'paused'),
      appMuted: this.#appMuted,
      lowDisk: this.#lowDisk,
      shortcuts: this.#deps.shortcuts(),
      outputDirectory: output,
      recordings,
    };
  }

  #item(journal: Journal): RecordingItem {
    const fileName = journal.publishedPath ? path.basename(journal.publishedPath) : `${journal.baseName}.${recordingExtension(journal.format)}`;
    return {
      id: journal.id,
      inputLabel: journal.inputLabel,
      marks: journal.marks, markLabels: journal.markLabels,
      needsMixChoice: journal.needsMixChoice,
      cleanupPending: journal.cleanupPending,
      canRename: !!journal.identities?.mix && !journal.cleanupPending && !journal.tracks?.some(role => !journal.identities?.[role]),
      canTrash: !!journal.identities?.mix && !journal.cleanupPending,
      mix: journal.mix, tracks: journal.state === 'published' ? journal.tracks : undefined, gaps: journal.gaps,
      status: STATUS_OF[journal.state],
      format: journal.format,
      bitrateKbps: journal.bitrateKbps,
      capture: captureOf(journal),
      fileName,
      durationMs: journal.durationMs,
      sizeBytes: journal.sizeBytes,
      createdAt: journal.createdAt,
      failure: journal.failure,
      warning: journal.warning,
      autoStop: journal.autoStop ?? null,
      fileAvailable: journal.state === 'published' ? this.#fileAvailable.get(journal.id) ?? true : false,
    };
  }

  /** Sends a fresh snapshot, for a change the service does not make itself (the output folder). */
  notify(): void {
    this.#publish();
  }

  /** Meter tests also acquire the capture devices. Don't start playback while opening them. */
  get capturing(): boolean { return !!this.#test || !!this.#active || this.#phase === 'starting'; }

  /** True while a recording is being made that must not contain this application's own sound (also its notification sounds). */
  get keepsAppSilent(): boolean {
    return !!this.#test?.excludeOwnAudio ||
      (this.#active !== null && this.#active.request.excludeOwnAudio && (this.#phase === 'starting' || this.#phase === 'recording'));
  }

  /** Follows the phase: a pause gives the sound back, as nothing is recorded meanwhile. */
  #syncMute() {
    const muted = this.#deps.muteApp !== undefined && this.keepsAppSilent;
    if (muted === this.#appMuted) return;
    this.#appMuted = muted;
    try { this.#deps.muteApp?.(muted); } catch (error) { this.#deps.log('The application could not be muted or unmuted.', error); }
  }

  #publish() {
    this.#syncMute();
    if (this.#disposed) return;
    this.#revision += 1;
    this.#deps.emit(this.snapshot());
  }

  /** The path of a published recording, for the main process to reveal or hand over; never sent to the renderer. */
  publishedMix(id: string) {
    const journal = this.#journals.get(id);
    return journal?.state === 'published' && journal.tracks?.length === 2 ? journal.mix : undefined;
  }

  publishedPath(id: string, role?: Role): string | null {
    const journal = this.#journals.get(id);
    if (!journal?.publishedPath || journal.state !== 'published') return null;
    return role ? journal.tracks?.includes(role) ? assetPath(journal.publishedPath, role) : null : journal.publishedPath;
  }

  /** Use existing ancestors only. Selecting a folder or inspecting the budget must not create files. */
  async storageBudget() {
    const volume = async (directory: string) => {
      for (;;) {
        const info = await stat(directory, { bigint: true }).catch(error => {
          if (error.code !== 'ENOENT') throw error;
          return null;
        });
        if (info) {
          if (!info.isDirectory() || info.dev === 0n) return null;
          const bytes = await this.#deps.freeDiskBytes(directory);
          return bytes !== null && Number.isFinite(bytes) && bytes >= 0 ? { bytes, dev: info.dev } : null;
        }
        const parent = path.dirname(directory);
        if (parent === directory) return null;
        directory = parent;
      }
    };
    const [tmp, out] = await Promise.all([this.#deps.store.root, this.#deps.outputDirectory().path].map(dir => volume(dir).catch(() => null)));
    return tmp && out ? { temporary: tmp.bytes, destination: out.bytes, shared: tmp.dev === out.dev } : null;
  }

  async editMarks(id: string, marks: number[], labels: string[], expected: number[], expectedLabels: string[] = []) {
    const journal = this.#journals.get(id);
    if (!journal || journal.state !== 'published') throw new RecorderError('not_found', 'Missing recording.');
    if (journal.cleanupPending || this.#trashing.has(id) || JSON.stringify(journal.marks ?? []) !== JSON.stringify(expected) ||
        JSON.stringify(journal.markLabels ?? []) !== JSON.stringify(expectedLabels))
      throw new RecorderError('busy', 'Recording changed.');
    if (marks.length > MAX_MARKS || marks.length !== labels.length ||
      marks.some((at, i) => !Number.isSafeInteger(at) || at < 0 || at >= journal.durationMs || at <= (marks[i - 1] ?? -1)))
      throw new RecorderError('invalid_request', 'Invalid marks.');
    this.#trashing.add(id);
    try {
      const next = { ...journal, marks: [...marks], markLabels: labels.map(name => name.trim()) };
      await this.#deps.store.write(next);
      this.#journals.set(id, next);
      this.#publish();
    } finally { this.#trashing.delete(id); }
  }

  async transcriptionFile(id: string, role?: Role) {
    const journal = this.#journals.get(id);
    if (!journal || this.#trashing.has(id)) throw new RecorderError('not_found', 'Recording unavailable.');
    if (role || journal.identities?.mix) return this.#verifiedPath(journal, role);
    // Older recordings without an identity can still be read, but their tracks cannot be inferred.
    const file = this.publishedPath(id);
    if (!file || !(await lstat(file).catch(() => null))?.isFile()) throw new RecorderError('not_found', 'Missing file.');
    return file;
  }

  // ── Start ──────────────────────────────────────────────────────────────────────────────────

  async listInputs(): Promise<InputDevice[]> {
    if (this.#disposed || this.#phase !== 'idle' || this.#test || this.#stopping) throw new RecorderError('busy', 'Recorder busy.');
    if (!this.#deps.source.listInputs) return [];
    if (this.#listing) return this.#listing;
    const request = this.#deps.source.listInputs();
    this.#listing = request;
    try { return await request; }
    catch (error) { throw new RecorderError('input_failed', 'Cannot list audio inputs.', { cause: error }); }
    finally { this.#listing = undefined; }
  }

  /** Meter only. No session, disk writes, shortcut preferences or automatic restart. */
  async testInput(inputId: string, onEnd?: () => void, mix?: StartRequest['mix'], exclude = false): Promise<void> {
    if (this.#disposed || this.#phase !== 'idle' || this.#test || this.#listing || this.#stopping) throw new RecorderError('busy', 'Recorder busy.');
    this.#testEnded = false;
    const test: InputTest = { since: this.#deps.now(), label: '', onEnd, mix, excludeOwnAudio: !!mix && exclude };
    this.#test = test;
    this.#publish();
    try {
      const started = await this.#deps.source.start({ excludeOwnAudio: test.excludeOwnAudio, inputId, ...mix && { dual: true } });
      if (this.#test !== test) return;
      test.label = started.input?.label ?? '';
      test.since = this.#deps.now();
      test.timer = setTimeout(() => { if (this.#test === test) void this.stopInputTest(); }, INPUT_TEST_MS);
      test.timer.unref?.();
      this.#publish();
    } catch (error) {
      if (this.#test !== test) return;
      await this.stopInputTest();
      throw new RecorderError(error instanceof SourceStartError ? error.code : 'input_failed', 'Input test failed.', { cause: error });
    }
  }

  async stopInputTest(): Promise<void> {
    const test = this.#test;
    if (!test) return;
    clearTimeout(test.timer);
    this.#test = undefined;
    test.onEnd?.();
    const stopping = this.#deps.source.stop().catch(error => this.#deps.log('Input test did not stop cleanly.', error));
    this.#stopping = stopping;
    await stopping;
    if (this.#stopping === stopping) this.#stopping = null;
    this.#publish();
  }

  async start(request: StartRequest): Promise<void> {
    if (this.#test) throw new RecorderError('busy', 'Input test in progress.');
    if (this.#disposed) throw new RecorderError('busy', 'The recorder is shutting down.');
    if (this.#phase !== 'idle' || this.#stopping) throw new RecorderError('already_recording', 'A recording is already running.');
    if (this.#deps.formats && !this.#deps.formats.includes(request.format)) throw new RecorderError('invalid_request', 'This format cannot be saved here.');
    // App audio exclusion concerns loopback only, never a microphone or a line input.
    if (request.mix && (!request.inputId || (!request.mix.system && !request.mix.input))) throw new RecorderError('invalid_request', 'Choose an input and enable at least one source.');
    if (request.inputId && !request.mix) request = { ...request, excludeOwnAudio: false };
    this.#testEnded = false;
    this.#phase = 'starting';
    this.#startAbort = new AbortController();
    const starting = this.#begin(request, this.#startAbort.signal);
    this.#starting = starting;
    this.#publish();
    try { await starting; }
    finally {
      if (this.#starting === starting) {
        this.#starting = null;
        this.#startAbort = undefined;
      }
    }
  }

  async #begin(request: StartRequest, signal: AbortSignal): Promise<void> {
    if (this.#listing) await this.#listing.catch(() => undefined);
    if (signal.aborted || this.#disposed) {
      this.#phase = 'idle';
      this.#publish();
      return;
    }
    const { store } = this.#deps;
    const id = this.#deps.newId();
    const createdAt = this.#deps.epoch();
    const directory = this.#deps.outputDirectory().path;
    const format: SourceFormat = { sampleRate: SESSION_FORMAT.sampleRate, channels: request.mix ? 2 : request.channels ?? SESSION_FORMAT.channels };
    const base = recordingBaseName(request.namePrefix, createdAt);
    const journal: Journal = {
      version: 1, id, state: 'recording', createdAt, format: request.format, bitrateKbps: request.bitrateKbps,
      ...(request.inputId ? { inputLabel: '' } : {}),
      ...(request.mix ? { mix: request.mix } : {}),
      sampleRate: format.sampleRate, channels: format.channels, durationMs: 0,
      baseName: request.partMinutes ? base + '-001' : base, outputDirectory: directory, publishedPath: null, sizeBytes: null, failure: null, warning: null,
    };
    let spool: Spool | null = null;
    let stems: Stems | undefined;
    try {
      await store.ensure(id);
      signal.throwIfAborted();
      if (request.mix) {
        const free = await Promise.all([store.directory(id), directory].map(dir => this.#deps.freeDiskBytes(dir).catch(() => null)));
        signal.throwIfAborted();
        if (free.some(bytes => bytes !== null && bytes < RECORDER_LIMITS.stopDiskBytes)) throw new RecorderError('disk_space_low', 'Insufficient space.');
        await store.savePolicy(id, request.mix);
        signal.throwIfAborted();
        stems = await Stems.create(store, id);
        signal.throwIfAborted();
      }
      spool = await Spool.create(store.audioPath(id), format);
      signal.throwIfAborted();
      await store.write(journal);
      signal.throwIfAborted();
    } catch (error) {
      await stems?.close().catch(() => undefined);
      await spool?.close().catch(() => undefined);
      await store.remove(id).catch(() => undefined);
      this.#phase = 'idle';
      this.#publish();
      if (signal.aborted || this.#disposed) return;
      if (error instanceof RecorderError) throw error;
      throw new RecorderError('capture_failed', 'The recording could not be prepared.', { cause: error });
    }
    const active: ActiveRecording = {
      id, journal, spool, stems, timeline: new Timeline(SESSION_FORMAT.sampleRate), request, format, powerId: null, heartbeat: null,
      offset: 0,
      volumes: request.partMinutes ? { base, number: 1, limit: Math.max(1, Math.round(Math.min(
        this.#deps.maxPartFrames ?? Infinity, request.partMinutes * 60 * format.sampleRate))), closing: Promise.resolve() } : undefined,
      restarting: false, frameLimit: Math.min(request.partMinutes ? Infinity : Math.floor(RECORDER_LIMITS.maxSpoolBytes / (format.channels * BYTES_PER_SAMPLE)),
        request.maxDurationMin ? request.maxDurationMin * 60 * format.sampleRate : Infinity),
      preRoll: request.startOnSound ? [] : null, heard: false, audibleFrames: 0, autoStop: null,
      lastAudibleAt: this.#deps.now(), lastLevelAt: 0, warning: null,
    };
    this.#active = active;
    // Before the capture starts, so its first moment is already without it.
    this.#syncMute();
    try {
      signal.throwIfAborted();
      this.#noteOrigin(active, await this.#deps.source.start({ excludeOwnAudio: request.excludeOwnAudio, inputId: request.inputId, ...(request.mix ? { dual: true } : {}) }));
    } catch (error) {
      this.#active = null;
      if (!signal.aborted) this.#deps.log?.('Capture could not be started.', error);
      await stems?.close().catch(() => undefined);
      await spool.close().catch(() => undefined);
      await store.remove(id).catch(() => undefined);
      this.#phase = 'idle';
      this.#publish();
      if (signal.aborted || this.#disposed) return;
      throw new RecorderError(error instanceof SourceStartError ? error.code : request.inputId ? 'input_failed' : 'capture_failed', 'Capture could not be started.', { cause: error });
    }
    if (signal.aborted || this.#disposed) {
      await this.#deps.source.stop().catch(() => undefined);
      this.#active = null;
      await stems?.close().catch(() => undefined);
      await spool.close().catch(() => undefined);
      await store.remove(id).catch(() => undefined);
      this.#phase = 'idle';
      this.#publish();
      return;
    }
    active.lastAudibleAt = this.#deps.now();
    if (!active.preRoll) active.timeline.start(active.lastAudibleAt);
    if (request.preventSleep) {
      try { active.powerId = this.#deps.power.start(); } catch (error) { this.#deps.log('The sleep blocker could not start.', error); }
    }
    active.heartbeat = setInterval(() => { void this.#heartbeat(active); }, this.#deps.heartbeatMs ?? SERVICE_POLICY.heartbeatMs);
    active.heartbeat.unref?.();
    this.#phase = 'recording';
    this.#prepareVolume(active);
    this.#publish();
  }

  /** Keeps what the system reported about the stream; it is shown beside the recording's own format. */
  #noteOrigin(active: ActiveRecording, started: SourceStart | undefined) {
    if (active.request.inputId) {
      active.inputId = started?.input?.id ?? active.request.inputId;
      active.journal = { ...active.journal, inputLabel: started?.input?.label ?? '' };
    }
    active.journal = { ...active.journal, sourceSampleRate: started?.origin?.sampleRate ?? null, sourceChannels: started?.origin?.channels ?? null };
  }

  // ── Blocks ─────────────────────────────────────────────────────────────────────────────────

  #onBlock(block: PcmBlock) {
    if (this.#test) {
      const { mix, since } = this.#test;
      if (mix && (!block.input || block.input.length !== block.samples.length)) return;
      const pair = mix && block.input ? mixBlock({ system: block.samples, input: block.input, missing: block.missing ?? 0 }, mix) : null;
      const { peak } = measureBlock(pair?.samples ?? block.samples, block.channels);
      this.#deps.emitLevel({ recordedMs: Math.max(0, Math.round(this.#deps.now() - since)), peak, silentMs: 0,
        ...pair && { dual: pair.level } });
      return;
    }
    const active = this.#active;
    if (!active || this.#phase !== 'recording' || this.#stopping || this.#disposed) return;
    let samples = block.sampleRate === SESSION_FORMAT.sampleRate && block.channels === SESSION_FORMAT.channels
      ? block.samples : convertBlock(block, SESSION_FORMAT);
    let pair: Pair | undefined, dual: LevelEvent['dual'];
    const stems = active.stems;
    if (stems && (!block.input || block.input.length !== samples.length || block.sequence === undefined)) return;
    if (block.sequence !== undefined) {
      if (active.sequence !== undefined && block.sequence <= active.sequence) return;
      active.sequenced = true;
      if (active.sequence !== undefined && block.sequence > active.sequence + 1 && !active.preRoll) {
        this.#gap(active, (block.sequence - active.sequence - 1) * samples.length / SESSION_FORMAT.channels);
        active.warning ??= 'source_ended';
      }
      active.sequence = block.sequence;
    }
    if (stems && active.request.mix && block.input) {
      stems.missing = block.missing ?? 0;
      pair = { system: samples, input: block.input, missing: stems.missing };
      const mixed = mixBlock(pair, active.request.mix);
      samples = mixed.samples;
      dual = mixed.level;
      if (stems.missing) active.warning ??= 'source_ended';
    }
    const frames = Math.floor(samples.length / SESSION_FORMAT.channels);
    if (frames === 0) return;
    const now = this.#deps.now();
    if (!active.sequenced && !active.preRoll && active.timeline.elapsedFrames(now) - frames >= active.frameLimit) {
      this.#endWhenDue(active);
      return;
    }
    // Measured before mixing, so the meter shows both sides of a mono recording as well.
    const { peak } = measureBlock(samples, SESSION_FORMAT.channels);
    const audible = (dual ? Math.max(dual.system, dual.input) : Math.max(peak[0], peak[1])) >= AUDIBLE_PEAK;
    if (active.preRoll && !audible) {
      active.preRoll.push({ samples, at: now, pair });
      while (active.preRoll.length > 0 && (now - active.preRoll[0].at >= SERVICE_POLICY.preRollMs ||
        (active.sequenced && active.preRoll.length * frames > SERVICE_POLICY.preRollMs * SESSION_FORMAT.sampleRate / 1000))) active.preRoll.shift();
    } else {
      if (active.preRoll) {
        const before = active.preRoll;
        active.preRoll = null;
        // A gap can occur just before the first sound, with no silent callback to expire old blocks.
        let remaining = SERVICE_POLICY.preRollMs * SESSION_FORMAT.sampleRate / 1000 * SESSION_FORMAT.channels;
        const recent: typeof before = [];
        for (let i = before.length - 1; i >= 0 && remaining > 0; i--) {
          const held = before[i];
          if (now - held.at > SERVICE_POLICY.preRollMs) break;
          const samples = held.samples.subarray(-remaining);
          recent.push({ samples, at: held.at, pair: held.pair && { ...held.pair,
            system: held.pair.system.subarray(-samples.length), input: held.pair.input.subarray(-samples.length) } });
          remaining -= samples.length;
        }
        for (const held of recent.reverse()) this.#write(active, held.samples, held.at, held.pair);
        this.#write(active, samples, now, pair);
        this.#publish();
      } else {
        this.#write(active, samples, now, pair);
      }
      if (audible) { active.heard = true; active.audibleFrames = active.timeline.frames; }
    }
    if (audible || dual?.missing) active.lastAudibleAt = now;
    if (now - active.lastLevelAt >= SERVICE_POLICY.levelIntervalMs) {
      active.lastLevelAt = now;
      this.#deps.emitLevel({
        recordedMs: framesToMs(active.timeline.frames, SESSION_FORMAT.sampleRate),
        peak, ...(dual ? { dual } : {}), silentMs: Math.max(0, Math.round(now - active.lastAudibleAt)),
      });
    }
    if (active.spool.error || active.stems?.error) void this.#autoStop(active, 'disk_space_low');
    else this.#endWhenDue(active);
  }

  /** Prepare empty exclusive spools before the boundary. The audio thread never waits for the encoder. */
  #prepareVolume(active: ActiveRecording) {
    const parts = active.volumes;
    if (!parts || parts.preparing || parts.next || parts.failed || active.offset + parts.limit >= active.frameLimit ||
      parts.limit - active.spool.dataBytes / (2 * active.format.channels) > 30 * active.format.sampleRate) return;
    const { store } = this.#deps;
    const id = this.#deps.newId();
    const journal: Journal = { ...active.journal, id, createdAt: this.#deps.epoch(), durationMs: 0,
      baseName: parts.base + '-' + String(parts.number + 1).padStart(3, '0'), marks: undefined,
      gaps: undefined, trackFrames: undefined, pauses: undefined, warning: null, autoStop: null };
    parts.preparing = (async () => {
      let stems: Stems | undefined, spool: Spool | undefined, owned = false;
      try {
        await store.reserve(id);
        owned = true;
        if (journal.mix) { await store.savePolicy(id, journal.mix); stems = await Stems.create(store, id); }
        spool = await Spool.create(store.audioPath(id), active.format);
        await store.write({ ...journal, ...journal.mix && { reservedPart: true as const } });
        parts.next = { id, journal, spool, stems };
      } catch (error) {
        parts.failed = true;
        this.#deps.log('Unable to prepare another recording volume.', error);
        await Promise.allSettled([spool?.close(), stems?.close()]);
        if (owned) await store.remove(id).catch(() => undefined);
      }
    })().finally(() => { parts.preparing = undefined; });
  }

  async #finishVolumes(active: ActiveRecording) {
    const parts = active.volumes;
    if (!parts) return;
    await parts.preparing;
    if (parts.next) {
      const { id, spool, stems } = parts.next;
      await Promise.allSettled([spool.close(), stems?.close()]);
      await this.#deps.store.remove(id).catch(() => undefined);
    }
    await parts.closing;
  }

  #rotateVolume(active: ActiveRecording) {
    const parts = active.volumes!;
    const next = parts.next;
    if (!next) {
      // Never run a spool past its bound or discard the audio before a failed rollover.
      active.frameLimit = active.offset + parts.limit;
      active.warning ??= parts.failed ? 'disk_space_low' : 'size_limit';
      return false;
    }
    const { journal, stems, spool, warning } = active;
    const durationMs = framesToMs(parts.limit, active.format.sampleRate);
    const marks = journal.marks ?? [];
    next.journal.marks = marks.filter(at => at >= durationMs).map(at => at - durationMs);
    const closed: Journal = { ...journal, marks: marks.filter(at => at < durationMs), state: 'finalizing', durationMs, warning };
    parts.number++;
    parts.next = undefined;
    active.offset += parts.limit;
    next.journal.createdAt = this.#deps.epoch();
    Object.assign(active, next, { warning: null });
    // Persist a mark that landed exactly on the boundary even if the next heartbeat never runs.
    void this.#deps.store.write(next.journal).catch(error => this.#deps.log('Cannot activate the volume journal.', error));
    this.#journals.set(closed.id, closed);
    const closing = Promise.allSettled([spool.close(), stems?.close()]);
    parts.closing = parts.closing.then(async () => {
      const failure = (await closing).some(item => item.status === 'rejected');
      const saved: Journal = { ...closed, ...stems?.metadata(), warning: failure ? 'disk_space_low' : warning };
      await this.#deps.store.write(saved).catch(error => this.#deps.log('Cannot update the volume journal.', error));
      this.#journals.set(saved.id, saved);
      this.#enqueueSave(saved, failure);
    });
    this.#publish();
    return true;
  }

  #append(active: ActiveRecording, data: Buffer, pair?: Pair) {
    const stride = active.format.channels * BYTES_PER_SAMPLE;
    const parts = active.volumes;
    for (let from = 0; from < data.length;) {
      if (parts && active.spool.dataBytes >= parts.limit * stride && !this.#rotateVolume(active)) return;
      const end = parts ? Math.min(data.length, from + parts.limit * stride - active.spool.dataBytes) : data.length;
      const shift = from / stride * 2;
      if (active.stems) {
        active.stems.missing = pair?.missing ?? 3;
        if (active.stems.missing) active.warning ??= 'source_ended';
      }
      active.stems?.append((end - from) / stride, pair && shift ? { system: pair.system.subarray(shift),
        input: pair.input.subarray(shift), missing: pair.missing } : pair);
      active.spool.append(data.subarray(from, end));
      from = end;
    }
    if (parts) this.#prepareVolume(active);
  }

  #write(active: ActiveRecording, samples: Float32Array, at: number, pair?: Pair) {
    const remaining = active.frameLimit - active.timeline.frames;
    if (remaining <= 0) return;
    const missing = active.timeline.accept(Math.floor(samples.length / SESSION_FORMAT.channels), at, active.sequenced);
    if (missing > 0) this.#writeSilence(active, Math.min(missing, remaining));
    if (missing >= remaining) return;
    samples = samples.subarray(0, (remaining - missing) * SESSION_FORMAT.channels);
    const mixed = active.format.channels === SESSION_FORMAT.channels ? samples
      : convertBlock({ samples, sampleRate: SESSION_FORMAT.sampleRate, channels: SESSION_FORMAT.channels }, active.format);
    this.#append(active, floatToPcm16(mixed), pair);
  }

  /** Ends a recording whose settings say it is over: long enough, or quiet for long enough after something was heard. */
  #endWhenDue(active: ActiveRecording, heartbeat = false) {
    if (this.#active !== active || this.#phase !== 'recording' || this.#stopping) return;
    const { silenceStopSec, maxDurationMin } = active.request;
    const elapsed = active.sequenced && !heartbeat ? active.timeline.frames : active.timeline.elapsedFrames(this.#deps.now());
    const limitReached = elapsed >= active.frameLimit;
    if (limitReached && (!maxDurationMin || (active.volumes && active.frameLimit < maxDurationMin * 60 * active.format.sampleRate))) { void this.#autoStop(active, 'size_limit'); return; }
    const due: AutoStopReason | null = limitReached ? 'duration'
      : silenceStopSec && !active.stems?.missing && !active.restarting && active.heard && this.#deps.now() - active.lastAudibleAt >= silenceStopSec * 1000 ? 'silence' : null;
    if (!due) return;
    active.autoStop = due;
    void this.#stopRecording(active, null).catch(error => this.#deps.log('The recording could not be stopped.', error));
  }

  // Only a skipped capture sequence or a measured host outage warrants padding.
  #gap(active: ActiveRecording, frames: number) {
    if (frames <= 0 || frames > SERVICE_POLICY.heartbeatMs * SESSION_FORMAT.sampleRate / 1000) return;
    const count = Math.min(frames, active.frameLimit - active.timeline.frames);
    if (count <= 0) return;
    active.timeline.accept(count, this.#deps.now(), true);
    this.#writeSilence(active, count);
  }

  #writeSilence(active: ActiveRecording, frames: number) {
    const bytesPerFrame = active.format.channels * BYTES_PER_SAMPLE;
    const chunk = Buffer.alloc(SERVICE_POLICY.padChunkFrames * bytesPerFrame);
    for (let left = frames; left > 0; left -= SERVICE_POLICY.padChunkFrames) {
      this.#append(active, left >= SERVICE_POLICY.padChunkFrames ? chunk : chunk.subarray(0, left * bytesPerFrame));
    }
  }

  async #heartbeat(active: ActiveRecording) {
    if (this.#active !== active || this.#stopping || this.#disposed) return;
    try {
      const writing = active.spool;
      await Promise.all([writing.patchHeader(), active.stems?.flush()]);
      if (this.#active !== active || this.#stopping || this.#disposed || writing !== active.spool) return;
      active.journal = { ...active.journal, ...active.stems?.metadata(), durationMs: framesToMs(active.timeline.frames - active.offset, SESSION_FORMAT.sampleRate) };
      await this.#deps.store.write(active.journal);
    } catch (error) {
      this.#deps.log('The recording could not be flushed.', error);
      void this.#autoStop(active, 'disk_space_low');
      return;
    }
    let free = await this.#deps.freeDiskBytes(this.#deps.store.directory(active.id)).catch(() => null);
    if (active.stems) {
      const outputFree = await this.#deps.freeDiskBytes(active.journal.outputDirectory).catch(() => null);
      if (outputFree !== null) free = Math.min(free ?? Infinity, outputFree);
    }
    if (this.#active !== active || this.#stopping || this.#disposed) return;
    // A source that delivers nothing while it is quiet still ends on time.
    this.#endWhenDue(active, true);
    if (free === null) return;
    const low = free < RECORDER_LIMITS.lowDiskBytes;
    if (low !== this.#lowDisk) { this.#lowDisk = low; this.#publish(); }
    if (free < RECORDER_LIMITS.stopDiskBytes) void this.#autoStop(active, 'disk_space_low');
  }

  // ── Pause, resume, stop ────────────────────────────────────────────────────────────────────

  pause(): void {
    const active = this.#active;
    if (!active || this.#phase !== 'recording') throw new RecorderError('not_recording', 'Nothing is being recorded.');
    this.#deps.source.setPaused?.(true);
    active.timeline.pause(this.#deps.now());
    active.stems?.pauses.push(active.timeline.frames - active.offset);
    if (active.preRoll) active.preRoll = [];
    this.#phase = 'paused';
    this.#publish();
  }

  resume(): void {
    const active = this.#active;
    if (!active || this.#phase !== 'paused') throw new RecorderError('not_recording', 'The recording is not paused.');
    this.#deps.source.setPaused?.(false);
    active.timeline.resume(this.#deps.now());
    active.sequence = undefined;
    active.lastAudibleAt = this.#deps.now();
    this.#phase = 'recording';
    this.#publish();
  }

  /** Marks this moment of the recording, to find it again later. */
  mark(): boolean {
    const active = this.#active;
    if (!active || this.#phase !== 'recording') throw new RecorderError('not_recording', 'Nothing is being recorded.');
    const marks = active.journal.marks ?? [];
    const at = framesToMs(active.timeline.frames - active.offset, SESSION_FORMAT.sampleRate);
    const last = marks.at(-1);
    // Nothing is written before the first sound, and a key held down is one mark.
    if (active.preRoll || marks.length >= MAX_MARKS || (last !== undefined && at - last < SERVICE_POLICY.markGapMs)) return false;
    active.journal = { ...active.journal, marks: [...marks, at] };
    // With the next heartbeat at the latest.
    void this.#deps.store.write(active.journal).catch(error => this.#deps.log('A mark could not be written yet.', error));
    this.#publish();
    return true;
  }

  async cancelStart(): Promise<void> {
    if (this.#phase !== 'starting') return;
    const starting = this.#starting;
    if (!this.#startAbort?.signal.aborted) {
      this.#startAbort?.abort();
      // Interrupt permission waits and enumeration. Keep the slot until late results are cleaned up.
      if (this.#active || this.#listing) await this.#deps.source.stop().catch(() => undefined);
    }
    await starting?.catch(() => undefined);
  }

  /** Stops and saves. During startup cancellation never creates a recording. */
  async stop(): Promise<void> {
    if (this.#phase === 'starting') return this.cancelStart();
    if (!this.#active) throw new RecorderError('not_recording', 'Nothing is being recorded.');
    await this.#stopRecording(this.#active, null);
  }

  /** Stops and throws the recording away. */
  async discardActive(): Promise<void> {
    if (this.#phase === 'starting') return this.cancelStart();
    const active = this.#active;
    if (!active) throw new RecorderError('not_recording', 'Nothing is being recorded.');
    await this.#stopRecording(active, 'discard');
  }

  #autoStop(active: ActiveRecording, warning: RecorderErrorCode): Promise<void> {
    if (this.#active !== active) return Promise.resolve();
    active.warning ??= warning;
    return this.#stopRecording(active, null).catch(error => this.#deps.log('The recording could not be stopped.', error));
  }

  #stopRecording(active: ActiveRecording, mode: 'discard' | null): Promise<void> {
    if (this.#stopping) return this.#stopping;
    const stopping = this.#doStop(active, mode).finally(() => { if (this.#stopping === stopping) this.#stopping = null; });
    this.#stopping = stopping;
    return stopping;
  }

  /** Never turn a stalled capture into minutes or hours of silence at stop or shutdown. */
  #finishTimeline(active: ActiveRecording, now: number): number {
    const before = active.timeline.frames;
    // Worklets send clocked silence. Never pad their backlog at stop.
    const tail = active.sequenced ? 0 : active.timeline.tail(now);
    if (tail > SERVICE_POLICY.heartbeatMs * active.format.sampleRate / 1000 || !before) {
      if (tail) active.warning ??= 'source_ended';
      return Math.min(before, active.frameLimit);
    }
    const frames = Math.min(active.timeline.frames, active.frameLimit);
    if (frames > before) this.#writeSilence(active, frames - before);
    return Math.min(frames, active.frameLimit);
  }

  async #doStop(active: ActiveRecording, mode: 'discard' | null): Promise<void> {
    const { store, source } = this.#deps;
    const stoppedAt = this.#deps.now();
    if (active.heartbeat) clearInterval(active.heartbeat);
    active.heartbeat = null;
    await source.stop().catch(error => this.#deps.log('Capture did not stop cleanly.', error));
    this.#active = null;
    this.#phase = 'idle';
    this.#lowDisk = false;
    this.#syncMute();
    if (active.powerId !== null) { try { this.#deps.power.stop(active.powerId); } catch { /* best effort */ } }
    const bySilence = active.autoStop === 'silence';
    const total = mode === 'discard' || bySilence ? Math.min(active.timeline.frames, active.frameLimit) : this.#finishTimeline(active, stoppedAt);
    // The quiet that ended the recording is not worth keeping, but for a short breath.
    const frames = Math.max(0, (bySilence ? Math.min(total, active.audibleFrames + (SERVICE_POLICY.quietTailMs * active.format.sampleRate) / 1000) : total) - active.offset);
    await this.#finishVolumes(active);
    let closeError: Error | null = null;
    try { await active.spool.close(frames * active.format.channels * BYTES_PER_SAMPLE); } catch (error) { closeError = error instanceof Error ? error : new Error('close failed'); }
    try { await active.stems?.close(frames); } catch { closeError = new Error('Track write failed'); }
    const durationMs = framesToMs(frames, SESSION_FORMAT.sampleRate);
    const failedEmpty = active.spool.dataBytes === 0 && !active.stems?.frames && (active.autoStop === 'duration' || active.warning !== null);
    if (mode === 'discard' || (!closeError && !failedEmpty && ((!active.stems?.frames && active.spool.dataBytes === 0) || (!active.offset && durationMs < SERVICE_POLICY.minimumDurationMs) || !frames))) {
      await store.remove(active.id).catch(() => undefined);
      this.#publish();
      return;
    }
    const marks = active.journal.marks?.filter(at => at < durationMs);
    const journal: Journal = { ...active.journal, ...active.stems?.metadata(), ...marks && { marks }, state: 'finalizing', durationMs, warning: closeError ? 'disk_space_low' : active.warning, autoStop: active.autoStop };
    try { await store.write(journal); } catch (error) { this.#deps.log('The journal could not be written.', error); }
    this.#journals.set(journal.id, journal);
    this.#publish();
    this.#enqueueSave(journal, !!closeError || failedEmpty);
  }

  // ── Saving ─────────────────────────────────────────────────────────────────────────────────

  #enqueueSave(journal: Journal, repair: boolean) {
    this.#saving = this.#saving.then(() => this.#save(journal.id, repair)).catch(error => this.#deps.log('A recording could not be saved.', error));
  }

  async #resumeDelivery(journal: Journal) {
    const done = await resumeDelivery(journal, this.#deps.epoch());
    if (!done) return false;
    await this.#deps.store.write(done);
    this.#journals.set(done.id, await this.#finishCleanup(done));
    this.#fileAvailable.set(done.id, true);
    return true;
  }

  async #save(id: string, repair: boolean): Promise<void> {
    const journal = this.#journals.get(id);
    if (!journal || this.#disposed) return;
    let working: Journal = { ...journal, state: 'finalizing', failure: null };
    this.#journals.set(id, working);
    this.#publish();
    try {
      if (working.delivery && await this.#resumeDelivery(working)) {
        await this.#trimHistory();
        this.#publish();
        return;
      }
      let spoolPath = this.#deps.store.audioPath(id);
      if (working.mix) {
        working = await repairPair(this.#deps.store, working);
        spoolPath = await recoverMix(this.#deps.store, working, this.#saveAbort.signal);
      } else if (repair) {
        // Queued bytes may never have reached disk. Validate before copying or encoding, including on retry.
        const repaired = await repairSpoolFile(this.#deps.store.audioPath(id)).catch(error => {
          throw new FinalizeError('recovery_failed', 'Cannot read the recording.', { cause: error });
        });
        if (!repaired) throw new FinalizeError('recovery_failed', 'Invalid recording header.');
        working = { ...working, ...repaired.format, durationMs: repaired.durationMs };
        if (!repaired.dataBytes) throw new FinalizeError('empty_recording', 'No audio was written.');
      }
      if (working.mix) {
        const available = await this.#deps.freeDiskBytes(working.outputDirectory).catch(() => null);
        const originals = working.mix.keepTracks ? 4 * ((working.trackFrames?.system ?? 0) + (working.trackFrames?.input ?? 0)) : 0;
        const bytesPerMs = working.format === 'wav' || working.format === 'flac' ? 192 : working.bitrateKbps / 8;
        if (available !== null && available < originals + bytesPerMs * working.durationMs + 65536) {
          throw new FinalizeError('disk_space_low', 'Insufficient space for the mix and tracks.');
        }
      }
      const tracks = working.mix?.keepTracks ? working.tracks ?? [] : working.mix ? [] : undefined;
      const result = await this.#deps.finalizer.run({
        publish: tracks?.length ? partial => deliver(this.#deps.store, working, partial, this.#saveAbort.signal) : undefined,
        id, spoolPath, verifyMix: !!working.mix, format: working.format, bitrateKbps: working.bitrateKbps, durationMs: working.durationMs, channels: working.channels,
        outputDirectory: working.outputDirectory, baseName: working.baseName, signal: this.#saveAbort.signal,
      });
      const identities = { mix: result.identity, system: working.delivery?.system, input: working.delivery?.input };
      const done: Journal = { ...working, delivery: undefined, tracks, identities, cleanupPending: !!working.mix, state: 'published',
        savedAt: this.#deps.epoch(), publishedPath: result.filePath, sizeBytes: result.sizeBytes, failure: null };
      await this.#deps.store.write(done);
      if (working.mix) this.#journals.set(id, await this.#finishCleanup(done));
      else {
        await this.#deps.store.removeAudio(id).catch(error => this.#deps.log('The spool could not be removed.', error));
        this.#journals.set(id, done);
      }
      this.#fileAvailable.set(id, true);
      await this.#trimHistory();
    } catch (error) {
      const code: RecorderErrorCode = error instanceof FinalizeError ? error.code : 'publish_failed';
      // A save stopped by the shutdown is not a failure: the audio is kept and offered again next time.
      const state: Journal['state'] = this.#disposed || this.#saveAbort.signal.aborted ? 'interrupted' : 'failed';
      const failed: Journal = { ...working, state, failure: state === 'failed' ? code : null };
      this.#journals.set(id, failed);
      await this.#deps.store.write(failed).catch(() => undefined);
      if (state === 'failed') this.#deps.log('A recording could not be saved.', error);
    }
    this.#publish();
  }

  async #verifiedPath(journal: Journal, role?: Role): Promise<string> {
    const expected = journal.identities?.[role ?? 'mix'];
    const file = journal.publishedPath;
    if (!file || journal.state !== 'published' || (role && !journal.tracks?.includes(role))) {
      throw new RecorderError('not_found', 'Unknown recording or track.');
    }
    const target = role ? assetPath(file, role) : file;
    if (!expected || await recordingIdentity(target, !!role).catch(() => null) !== expected) {
      throw new RecorderError('file_changed', 'Cannot verify the original recording.');
    }
    return target;
  }

  async #finishCleanup(journal: Journal): Promise<Journal> {
    const { store } = this.#deps;
    try {
      if (!(await lstat(store.directory(journal.id))).isDirectory()) throw new Error('Invalid session directory.');
      await this.#verifiedPath(journal);
      for (const role of journal.tracks ?? []) await this.#verifiedPath(journal, role);
      await clearSpools(store, journal.id);
      const clean = { ...journal, cleanupPending: false };
      await store.write(clean);
      return clean;
    } catch (error) {
      this.#deps.log('Private recording cleanup deferred.', error);
      return journal;
    }
  }

  /** Validate the entire selection first. Recheck each file after every asynchronous shell operation. */
  async trashRecording(id: string, tracks: Role[], trash: (file: string) => Promise<void>) {
    let journal = this.#journals.get(id);
    if (!journal) throw new RecorderError('not_found', 'Unknown recording.');
    if (this.#trashing.has(id) || journal.cleanupPending) throw new RecorderError('busy', 'Recording is busy.');
    this.#trashing.add(id);
    try {
      const selected = new Set(tracks);
      await this.#verifiedPath(journal);
      for (const role of selected) await this.#verifiedPath(journal, role);
      for (const role of selected) {
        await trash(await this.#verifiedPath(journal, role));
        journal = { ...journal, tracks: journal.tracks?.filter(item => item !== role),
          identities: { ...journal.identities, [role]: undefined } };
        this.#journals.set(id, journal);
        this.#publish();
        await this.#deps.store.write(journal);
      }
      await trash(await this.#verifiedPath(journal));
      await this.#forget(id);
    } catch (error) {
      if (error instanceof RecorderError) throw error;
      this.#deps.log('Cannot finish moving the recording.', error);
      throw new RecorderError('trash_failed', 'Cannot move all selected files.', { cause: error });
    } finally { this.#trashing.delete(id); }
  }

  /** Gives a saved recording another name, and the folder of its two tracks with it. Nothing is ever replaced. */
  async rename(id: string, text: string): Promise<string> {
    const journal = this.#journals.get(id);
    const file = journal?.publishedPath;
    if (!journal || !file || journal.state !== 'published') throw new RecorderError('not_found', 'Unknown recording.');
    if (this.#trashing.has(id) || journal.cleanupPending) throw new RecorderError('busy', 'Recording is busy.');
    const baseName = givenName(text);
    if (!baseName) throw new RecorderError('invalid_request', 'No usable name.');
    const target = path.join(path.dirname(file), baseName + path.extname(file));
    if (target === file) return path.basename(file);
    this.#trashing.add(id);
    try {
      if (!journal.identities?.mix) throw new RecorderError('file_changed', 'Missing original recording identity.');
      await this.#verifiedPath(journal);
      const folders = journal.tracks?.length ? { from: assetDirectory(file), to: assetDirectory(target) } : null;
      for (const role of journal.tracks ?? []) await this.#verifiedPath(journal, role);
      // Only another way to write the same name: the file finds itself there.
      const taken = await inode(target);
      const same = taken !== null && file.toLowerCase() === target.toLowerCase() && await inode(file) === taken;
      if (taken && !same) throw new RecorderError('name_taken', 'The name is taken.');
      if (folders) {
        const occupied = await inode(folders.to);
        if (occupied && (!same || await inode(folders.from) !== occupied)) throw new RecorderError('name_taken', 'The track folder name is taken.');
      }
      if (folders) await rename(folders.from, folders.to);
      try { await (same ? rename(file, target) : move(file, target, journal.identities.mix)); }
      catch (error) {
        if (folders) await rename(folders.to, folders.from).catch(problem => this.#deps.log('The track folder keeps its new name.', problem));
        throw error;
      }
      const renamed: Journal = { ...journal, baseName, publishedPath: target,
        identities: { ...journal.identities, mix: await recordingIdentity(target) } };
      this.#journals.set(id, renamed);
      await this.#deps.store.write(renamed);
      return path.basename(target);
    } catch (error) {
      if (error instanceof RecorderError) throw error;
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new RecorderError('name_taken', 'The name is taken.', { cause: error });
      throw new RecorderError('output_dir_unwritable', 'The recording cannot be renamed.', { cause: error });
    } finally {
      this.#trashing.delete(id);
      this.#publish();
    }
  }

  /** Tries again to save a recording that failed or was interrupted, into the folder chosen now. */
  recover(id: string, keepTracks?: boolean): void {
    const journal = this.#journals.get(id);
    if (!journal) throw new RecorderError('not_found', 'The recording is unknown.');
    if (journal.state !== 'failed' && journal.state !== 'interrupted') throw new RecorderError('busy', 'The recording cannot be recovered now.');
    if (journal.needsMixChoice && keepTracks === undefined) throw new RecorderError('invalid_request', 'Confirm the recovery mix first.');
    const mix = journal.needsMixChoice ? { system: 50, input: 50, keepTracks: !!keepTracks } : journal.mix;
    const moved: Journal = { ...journal, mix, needsMixChoice: false, state: 'finalizing', failure: null, outputDirectory: this.#deps.outputDirectory().path };
    this.#journals.set(id, moved);
    void this.#deps.store.write(moved).catch(() => undefined);
    this.#publish();
    this.#enqueueSave(moved, true);
  }

  /** Removes an entry: a finished one leaves the list (its file stays), an unfinished one loses its audio. */
  async remove(id: string): Promise<void> {
    const journal = this.#journals.get(id);
    if (!journal) throw new RecorderError('not_found', 'The recording is unknown.');
    if (this.#trashing.has(id) || journal.cleanupPending || journal.state === 'finalizing' || journal.state === 'recording') throw new RecorderError('busy', 'The recording is being saved.');
    await this.#forget(id);
  }

  async #forget(id: string) {
    this.#journals.delete(id);
    this.#fileAvailable.delete(id);
    await this.#deps.store.remove(id).catch(error => this.#deps.log('A recording could not be removed.', error));
    this.#publish();
  }

  /** Drops every finished record at once: their files stay where they are. Recordings that are not finished are kept. */
  async clearFinished(): Promise<number> {
    const finished = [...this.#journals.values()].filter(journal => journal.state === 'published' && !journal.cleanupPending && !this.#trashing.has(journal.id));
    for (const journal of finished) {
      this.#journals.delete(journal.id);
      this.#fileAvailable.delete(journal.id);
    }
    await Promise.all(finished.map(journal => this.#deps.store.remove(journal.id).catch(error => this.#deps.log('A recording could not be removed.', error))));
    this.#publish();
    return finished.length;
  }

  /** The list keeps the newest records only; the oldest finished ones go (never their files). */
  async #trimHistory(): Promise<void> {
    const finished = [...this.#journals.values()].filter(journal => journal.state === 'published' && !journal.cleanupPending && !this.#trashing.has(journal.id)).sort(newestFirst);
    for (const old of finished.slice(RECORDER_LIMITS.historyItems)) {
      if (this.#trashing.has(old.id)) continue;
      this.#journals.delete(old.id);
      this.#fileAvailable.delete(old.id);
      await this.#deps.store.remove(old.id).catch(() => undefined);
    }
  }

  // ── Source trouble and shutdown ────────────────────────────────────────────────────────────

  async #onSourceEnded(reason: SourceEndReason) {
    if (this.#test) { this.#testEnded = reason !== 'closed'; await this.stopInputTest(); return; }
    const active = this.#active;
    if (!active || active.restarting || this.#stopping || this.#disposed || this.#phase === 'starting' || reason === 'closed') return;
    active.restarting = true;
    const outageStart = active.timeline.wallFrames(this.#deps.now());
    try {
      if (active.inputId === 'default' || active.inputId === 'communications') {
        await this.#autoStop(active, 'source_ended');
        return;
      }
      for (let attempt = 1; attempt <= SERVICE_POLICY.restartAttempts; attempt++) {
        await this.#deps.sleep(SERVICE_POLICY.restartDelayMs * attempt);
        if (this.#active !== active || this.#stopping || this.#disposed) return;
        try {
          const started = await this.#deps.source.start({ paused: this.#phase === 'paused', excludeOwnAudio: active.request.excludeOwnAudio, inputId: active.inputId, ...(active.stems ? { dual: true } : {}) });
          if (this.#active === active && !this.#stopping && !this.#disposed) {
            active.sequence = undefined;
            if (active.sequenced && !active.preRoll) this.#gap(active, active.timeline.wallFrames(this.#deps.now()) - outageStart);
            this.#noteOrigin(active, started);
            this.#publish();
          }
          return;
        } catch (error) { this.#deps.log(`Capture could not be restarted (attempt ${attempt}).`, error); }
      }
      await this.#autoStop(active, 'source_ended');
    } finally {
      active.restarting = false;
    }
  }

  /**
   * The application is closing. A running recording keeps what it has and is offered for recovery
   * next time; a save in progress is stopped and offered again as well.
   */
  async shutdown(): Promise<void> {
    this.#disposed = true;
    this.#saveAbort.abort();
    await this.cancelStart();
    await this.stopInputTest();
    await this.#starting?.catch(() => undefined);
    await this.#stopping?.catch(() => undefined);
    const active = this.#active;
    if (active) {
      if (active.heartbeat) clearInterval(active.heartbeat);
      active.heartbeat = null;
      await this.#deps.source.stop().catch(() => undefined);
      this.#active = null;
      this.#syncMute();
      if (active.powerId !== null) { try { this.#deps.power.stop(active.powerId); } catch { /* best effort */ } }
      const total = this.#finishTimeline(active, this.#deps.now());
      const frames = Math.max(0, total - active.offset);
      await this.#finishVolumes(active);
      await active.spool.close().catch(() => undefined);
      await active.stems?.close().catch(() => undefined);
      if (active.spool.dataBytes > 0 || active.stems?.frames) {
        const durationMs = framesToMs(frames, SESSION_FORMAT.sampleRate);
        await this.#deps.store.write({ ...active.journal, ...active.stems?.metadata(), state: 'interrupted', durationMs, warning: active.warning }).catch(() => undefined);
      } else {
        await this.#deps.store.remove(active.id).catch(() => undefined);
      }
    }
    await this.#saving.catch(() => undefined);
    await this.#deps.source.stop().catch(() => undefined);
  }
}
