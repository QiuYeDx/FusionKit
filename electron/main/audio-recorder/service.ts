import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  CAPTURE_BIT_DEPTH, RECORDER_LIMITS, type AutoStopReason, type CaptureSpec, type LevelEvent, type OutputDirectorySummary, type RecorderErrorCode, type RecorderPhase, type RecorderSnapshot,
  type RecordingFormat, type RecordingItem, type RecordingStatus, type ShortcutsState, type StartRequest,
} from '../../../src/audio-recorder/contract';
import { FinalizeError, recordingExtension, partialFileName, type FinalizeJob, type FinalizeResult } from './finalize';
import { AUDIBLE_PEAK, convertBlock, measureBlock, Timeline, type PcmBlock } from './pcm';
import { SESSION_FORMAT, SourceStartError, type PcmFrameSource, type SourceEndReason, type SourceFormat, type SourceStart } from './source';
import { repairSpoolFile, Spool } from './spool';
import type { Journal, SessionStore } from './store';
import { BYTES_PER_SAMPLE, floatToPcm16, framesToMs } from './wav';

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
  emit: (snapshot: RecorderSnapshot) => void;
  emitLevel: (level: LevelEvent) => void;
  log: (message: string, error?: unknown) => void;
}

export const SERVICE_POLICY = Object.freeze({
  /** The spool header, the journal and the disk are looked after this often while recording. */
  heartbeatMs: 5_000,
  levelIntervalMs: 66,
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

interface ActiveRecording {
  id: string;
  journal: Journal;
  spool: Spool;
  timeline: Timeline;
  request: StartRequest;
  /** What is written down: the session's rate, in the channels the request asked for. */
  format: SourceFormat;
  /** Blocks heard while waiting for the first sound; null once the recording writes. */
  preRoll: { samples: Float32Array; at: number }[] | null;
  /** Something audible has been written, and where it last was (in frames). */
  heard: boolean;
  audibleFrames: number;
  autoStop: AutoStopReason | null;
  powerId: number | null;
  heartbeat: ReturnType<typeof setInterval> | null;
  lastAudibleAt: number;
  lastLevelAt: number;
  warning: RecorderErrorCode | null;
}

const UNSAFE_NAME = /[<>:"/\\|?*\u0000-\u001f]/g;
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

export class RecorderService {
  readonly #deps: RecorderDependencies;
  readonly #journals = new Map<string, Journal>();
  readonly #fileAvailable = new Map<string, boolean>();
  #phase: RecorderPhase = 'idle';
  #active: ActiveRecording | null = null;
  #starting: Promise<void> | null = null;
  #stopping: Promise<void> | null = null;
  #restarting = false;
  /** A stop or discard was asked while the recording was still starting. */
  #cancelStart = false;
  #lowDisk = false;
  #appMuted = false;
  #revision = 0;
  #saving: Promise<void> = Promise.resolve();
  #saveAbort = new AbortController();
  #disposed = false;

  constructor(dependencies: RecorderDependencies) {
    this.#deps = dependencies;
    dependencies.source.setBlockListener(block => this.#onBlock(block));
    dependencies.source.setEndListener(reason => { void this.#onSourceEnded(reason); });
  }

  // ── Startup ────────────────────────────────────────────────────────────────────────────────

  /**
   * Reads what earlier runs left. A recording that was still being made or saved becomes
   * `interrupted` with its audio repaired to the file's length; an empty one, and a folder without a
   * journal, are removed; old finished entries beyond the history limit are dropped.
   */
  async initialize(): Promise<void> {
    const published: Journal[] = [];
    for (const { id, journal } of await this.#deps.store.list()) {
      try {
        if (!journal) { await this.#deps.store.remove(id); continue; }
        if (journal.state === 'published') { published.push(journal); this.#journals.set(id, journal); continue; }
        const repaired = await repairSpoolFile(this.#deps.store.audioPath(id));
        if (!repaired || repaired.dataBytes === 0) { await this.#deps.store.remove(id); continue; }
        const next: Journal = journal.state === 'failed' ? journal
          : { ...journal, state: 'interrupted', durationMs: repaired.durationMs, sampleRate: repaired.format.sampleRate, channels: repaired.format.channels };
        if (next !== journal) await this.#deps.store.write(next);
        this.#journals.set(id, next);
        await this.#removePartial(next);
      } catch (error) {
        this.#deps.log('A recording left by an earlier run could not be read.', error);
      }
    }
    published.sort((a, b) => b.createdAt - a.createdAt);
    for (const old of published.slice(RECORDER_LIMITS.historyItems)) {
      this.#journals.delete(old.id);
      await this.#deps.store.remove(old.id).catch(() => undefined);
    }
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
    const recordings = [...this.#journals.values()]
      .filter(journal => journal.id !== activeId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, RECORDER_LIMITS.historyItems)
      .map(journal => this.#item(journal));
    return {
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

  /** True while a recording is being made that must not contain this application's own sound (also its notification sounds). */
  get keepsAppSilent(): boolean {
    return this.#active !== null && this.#active.request.excludeOwnAudio && (this.#phase === 'starting' || this.#phase === 'recording');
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
  publishedPath(id: string): string | null {
    const journal = this.#journals.get(id);
    return journal?.state === 'published' ? journal.publishedPath : null;
  }

  // ── Start ──────────────────────────────────────────────────────────────────────────────────

  async start(request: StartRequest): Promise<void> {
    if (this.#disposed) throw new RecorderError('busy', 'The recorder is shutting down.');
    if (this.#phase !== 'idle' || this.#stopping) throw new RecorderError('already_recording', 'A recording is already running.');
    if (this.#deps.formats && !this.#deps.formats.includes(request.format)) throw new RecorderError('invalid_request', 'This format cannot be saved here.');
    this.#phase = 'starting';
    this.#cancelStart = false;
    this.#publish();
    const starting = this.#begin(request);
    this.#starting = starting;
    try { await starting; }
    finally { if (this.#starting === starting) this.#starting = null; }
  }

  async #begin(request: StartRequest): Promise<void> {
    const { store } = this.#deps;
    const id = this.#deps.newId();
    const createdAt = this.#deps.epoch();
    const directory = this.#deps.outputDirectory().path;
    const format: SourceFormat = { sampleRate: SESSION_FORMAT.sampleRate, channels: request.channels ?? SESSION_FORMAT.channels };
    const journal: Journal = {
      version: 1, id, state: 'recording', createdAt, format: request.format, bitrateKbps: request.bitrateKbps,
      sampleRate: format.sampleRate, channels: format.channels, durationMs: 0,
      baseName: recordingBaseName(request.namePrefix, createdAt), outputDirectory: directory, publishedPath: null, sizeBytes: null, failure: null, warning: null,
    };
    let spool: Spool | null = null;
    try {
      await store.ensure(id);
      spool = await Spool.create(store.audioPath(id), format);
      await store.write(journal);
    } catch (error) {
      await spool?.close().catch(() => undefined);
      await store.remove(id).catch(() => undefined);
      this.#phase = 'idle';
      this.#publish();
      throw new RecorderError('capture_failed', 'The recording could not be prepared.', { cause: error });
    }
    const active: ActiveRecording = {
      id, journal, spool, timeline: new Timeline(SESSION_FORMAT.sampleRate), request, format, powerId: null, heartbeat: null,
      preRoll: request.startOnSound ? [] : null, heard: false, audibleFrames: 0, autoStop: null,
      lastAudibleAt: this.#deps.now(), lastLevelAt: 0, warning: null,
    };
    this.#active = active;
    // Before the capture starts, so its first moment is already without it.
    this.#syncMute();
    try {
      this.#noteOrigin(active, await this.#deps.source.start({ excludeOwnAudio: request.excludeOwnAudio }));
    } catch (error) {
      this.#active = null;
      this.#deps.log?.('Capture could not be started.', error);
      await spool.close().catch(() => undefined);
      await store.remove(id).catch(() => undefined);
      this.#phase = 'idle';
      this.#publish();
      throw new RecorderError(error instanceof SourceStartError ? error.code : 'capture_failed', 'Capture could not be started.', { cause: error });
    }
    if (this.#cancelStart || this.#disposed) {
      await this.#deps.source.stop().catch(() => undefined);
      this.#active = null;
      await spool.close().catch(() => undefined);
      await store.remove(id).catch(() => undefined);
      this.#phase = 'idle';
      this.#publish();
      return;
    }
    active.lastAudibleAt = this.#deps.now();
    if (request.preventSleep) {
      try { active.powerId = this.#deps.power.start(); } catch (error) { this.#deps.log('The sleep blocker could not start.', error); }
    }
    active.heartbeat = setInterval(() => { void this.#heartbeat(active); }, this.#deps.heartbeatMs ?? SERVICE_POLICY.heartbeatMs);
    active.heartbeat.unref?.();
    this.#phase = 'recording';
    this.#publish();
  }

  /** Keeps what the system reported about the stream; it is shown beside the recording's own format. */
  #noteOrigin(active: ActiveRecording, started: SourceStart | undefined) {
    active.journal = { ...active.journal, sourceSampleRate: started?.origin?.sampleRate ?? null, sourceChannels: started?.origin?.channels ?? null };
  }

  // ── Blocks ─────────────────────────────────────────────────────────────────────────────────

  #onBlock(block: PcmBlock) {
    const active = this.#active;
    if (!active || this.#phase !== 'recording' || this.#stopping) return;
    const samples = block.sampleRate === SESSION_FORMAT.sampleRate && block.channels === SESSION_FORMAT.channels
      ? block.samples : convertBlock(block, SESSION_FORMAT);
    const frames = Math.floor(samples.length / SESSION_FORMAT.channels);
    if (frames === 0) return;
    const now = this.#deps.now();
    // Measured before mixing, so the meter shows both sides of a mono recording as well.
    const { peak } = measureBlock(samples, SESSION_FORMAT.channels);
    const audible = Math.max(peak[0], peak[1]) >= AUDIBLE_PEAK;
    if (active.preRoll && !audible) {
      active.preRoll.push({ samples, at: now });
      while (active.preRoll.length > 0 && now - active.preRoll[0].at >= SERVICE_POLICY.preRollMs) active.preRoll.shift();
    } else {
      if (active.preRoll) {
        const before = active.preRoll;
        active.preRoll = null;
        for (const held of before) this.#write(active, held.samples, held.at);
        this.#write(active, samples, now);
        this.#publish();
      } else {
        this.#write(active, samples, now);
      }
      if (audible) { active.heard = true; active.audibleFrames = active.timeline.frames; }
    }
    if (audible) active.lastAudibleAt = now;
    if (now - active.lastLevelAt >= SERVICE_POLICY.levelIntervalMs) {
      active.lastLevelAt = now;
      this.#deps.emitLevel({
        recordedMs: framesToMs(active.timeline.frames, SESSION_FORMAT.sampleRate),
        peak, silentMs: Math.max(0, Math.round(now - active.lastAudibleAt)),
      });
    }
    if (active.spool.dataBytes >= RECORDER_LIMITS.maxSpoolBytes) void this.#autoStop(active, 'size_limit');
    else if (active.spool.error) void this.#autoStop(active, 'disk_space_low');
    else this.#endWhenDue(active);
  }

  #write(active: ActiveRecording, samples: Float32Array, at: number) {
    const missing = active.timeline.accept(Math.floor(samples.length / SESSION_FORMAT.channels), at);
    if (missing > 0) this.#writeSilence(active, missing);
    const mixed = active.format.channels === SESSION_FORMAT.channels ? samples
      : convertBlock({ samples, sampleRate: SESSION_FORMAT.sampleRate, channels: SESSION_FORMAT.channels }, active.format);
    active.spool.append(floatToPcm16(mixed));
  }

  /** Ends a recording whose settings say it is over: long enough, or quiet for long enough after something was heard. */
  #endWhenDue(active: ActiveRecording) {
    if (this.#active !== active || this.#phase !== 'recording' || this.#stopping) return;
    const { silenceStopSec, maxDurationMin } = active.request;
    const due: AutoStopReason | null = maxDurationMin && framesToMs(active.timeline.frames, active.format.sampleRate) >= maxDurationMin * 60_000 ? 'duration'
      : silenceStopSec && active.heard && this.#deps.now() - active.lastAudibleAt >= silenceStopSec * 1000 ? 'silence' : null;
    if (!due) return;
    active.autoStop = due;
    void this.#stopRecording(active, null).catch(error => this.#deps.log('The recording could not be stopped.', error));
  }

  #writeSilence(active: ActiveRecording, frames: number) {
    const bytesPerFrame = active.format.channels * BYTES_PER_SAMPLE;
    const chunk = Buffer.alloc(SERVICE_POLICY.padChunkFrames * bytesPerFrame);
    for (let left = frames; left > 0; left -= SERVICE_POLICY.padChunkFrames) {
      active.spool.append(left >= SERVICE_POLICY.padChunkFrames ? chunk : chunk.subarray(0, left * bytesPerFrame));
    }
  }

  async #heartbeat(active: ActiveRecording) {
    if (this.#active !== active || this.#stopping) return;
    try {
      await active.spool.patchHeader();
      active.journal = { ...active.journal, durationMs: framesToMs(active.timeline.frames, SESSION_FORMAT.sampleRate) };
      await this.#deps.store.write(active.journal);
    } catch (error) {
      this.#deps.log('The recording could not be flushed.', error);
      void this.#autoStop(active, 'disk_space_low');
      return;
    }
    const free = await this.#deps.freeDiskBytes(this.#deps.store.directory(active.id)).catch(() => null);
    if (this.#active !== active) return;
    // A source that delivers nothing while it is quiet still ends on time.
    this.#endWhenDue(active);
    if (free === null) return;
    const low = free < RECORDER_LIMITS.lowDiskBytes;
    if (low !== this.#lowDisk) { this.#lowDisk = low; this.#publish(); }
    if (free < RECORDER_LIMITS.stopDiskBytes) void this.#autoStop(active, 'disk_space_low');
  }

  // ── Pause, resume, stop ────────────────────────────────────────────────────────────────────

  pause(): void {
    const active = this.#active;
    if (!active || this.#phase !== 'recording') throw new RecorderError('not_recording', 'Nothing is being recorded.');
    active.timeline.pause(this.#deps.now());
    if (active.preRoll) active.preRoll = [];
    this.#phase = 'paused';
    this.#publish();
  }

  resume(): void {
    const active = this.#active;
    if (!active || this.#phase !== 'paused') throw new RecorderError('not_recording', 'The recording is not paused.');
    active.timeline.resume(this.#deps.now());
    active.lastAudibleAt = this.#deps.now();
    this.#phase = 'recording';
    this.#publish();
  }

  /** Stops and saves. During `starting` it cancels the start instead and nothing is saved. */
  async stop(): Promise<void> {
    if (this.#phase === 'starting') {
      this.#cancelStart = true;
      await this.#starting?.catch(() => undefined);
      return;
    }
    if (!this.#active) throw new RecorderError('not_recording', 'Nothing is being recorded.');
    await this.#stopRecording(this.#active, null);
  }

  /** Stops and throws the recording away. */
  async discardActive(): Promise<void> {
    if (this.#phase === 'starting') { this.#cancelStart = true; await this.#starting?.catch(() => undefined); return; }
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

  async #doStop(active: ActiveRecording, mode: 'discard' | null): Promise<void> {
    const { store, source } = this.#deps;
    if (active.heartbeat) clearInterval(active.heartbeat);
    active.heartbeat = null;
    await source.stop().catch(error => this.#deps.log('Capture did not stop cleanly.', error));
    this.#active = null;
    this.#phase = 'idle';
    this.#lowDisk = false;
    this.#syncMute();
    if (active.powerId !== null) { try { this.#deps.power.stop(active.powerId); } catch { /* best effort */ } }
    const bySilence = active.autoStop === 'silence';
    const tail = mode === 'discard' || bySilence ? 0 : active.timeline.tail(this.#deps.now());
    if (tail > 0) this.#writeSilence(active, tail);
    // The quiet that ended the recording is not worth keeping, but for a short breath.
    const frames = bySilence ? Math.min(active.timeline.frames, active.audibleFrames + (SERVICE_POLICY.quietTailMs * active.format.sampleRate) / 1000) : active.timeline.frames;
    let closeError: Error | null = null;
    try { await active.spool.close(frames * active.format.channels * BYTES_PER_SAMPLE); } catch (error) { closeError = error instanceof Error ? error : new Error('close failed'); }
    const durationMs = framesToMs(frames, SESSION_FORMAT.sampleRate);
    if (mode === 'discard' || active.spool.dataBytes === 0 || durationMs < SERVICE_POLICY.minimumDurationMs) {
      await store.remove(active.id).catch(() => undefined);
      this.#publish();
      return;
    }
    const journal: Journal = { ...active.journal, state: 'finalizing', durationMs, warning: closeError ? 'disk_space_low' : active.warning, autoStop: active.autoStop };
    try { await store.write(journal); } catch (error) { this.#deps.log('The journal could not be written.', error); }
    this.#journals.set(journal.id, journal);
    this.#publish();
    this.#enqueueSave(journal);
  }

  // ── Saving ─────────────────────────────────────────────────────────────────────────────────

  #enqueueSave(journal: Journal) {
    this.#saving = this.#saving.then(() => this.#save(journal.id)).catch(error => this.#deps.log('A recording could not be saved.', error));
  }

  async #save(id: string): Promise<void> {
    const journal = this.#journals.get(id);
    if (!journal || this.#disposed) return;
    const working: Journal = { ...journal, state: 'finalizing', failure: null };
    this.#journals.set(id, working);
    this.#publish();
    try {
      const result = await this.#deps.finalizer.run({
        id, spoolPath: this.#deps.store.audioPath(id), format: working.format, bitrateKbps: working.bitrateKbps, durationMs: working.durationMs, channels: working.channels,
        outputDirectory: working.outputDirectory, baseName: working.baseName, signal: this.#saveAbort.signal,
      });
      const done: Journal = { ...working, state: 'published', publishedPath: result.filePath, sizeBytes: result.sizeBytes, failure: null };
      await this.#deps.store.write(done).catch(error => this.#deps.log('The journal could not be written.', error));
      await this.#deps.store.removeAudio(id).catch(error => this.#deps.log('The spool could not be removed.', error));
      // Seen as saved only once the audio it came from is gone.
      this.#journals.set(id, done);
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

  /** Tries again to save a recording that failed or was interrupted, into the folder chosen now. */
  recover(id: string): void {
    const journal = this.#journals.get(id);
    if (!journal) throw new RecorderError('not_found', 'The recording is unknown.');
    if (journal.state !== 'failed' && journal.state !== 'interrupted') throw new RecorderError('busy', 'The recording cannot be recovered now.');
    const moved: Journal = { ...journal, state: 'finalizing', failure: null, outputDirectory: this.#deps.outputDirectory().path };
    this.#journals.set(id, moved);
    void this.#deps.store.write(moved).catch(() => undefined);
    this.#publish();
    this.#enqueueSave(moved);
  }

  /** Removes an entry: a finished one leaves the list (its file stays), an unfinished one loses its audio. */
  async remove(id: string): Promise<void> {
    const journal = this.#journals.get(id);
    if (!journal) throw new RecorderError('not_found', 'The recording is unknown.');
    if (journal.state === 'finalizing' || journal.state === 'recording') throw new RecorderError('busy', 'The recording is being saved.');
    this.#journals.delete(id);
    this.#fileAvailable.delete(id);
    await this.#deps.store.remove(id).catch(error => this.#deps.log('A recording could not be removed.', error));
    this.#publish();
  }

  /** Drops every finished record at once: their files stay where they are. Recordings that are not finished are kept. */
  async clearFinished(): Promise<number> {
    const finished = [...this.#journals.values()].filter(journal => journal.state === 'published');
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
    const finished = [...this.#journals.values()].filter(journal => journal.state === 'published').sort((a, b) => b.createdAt - a.createdAt);
    for (const old of finished.slice(RECORDER_LIMITS.historyItems)) {
      this.#journals.delete(old.id);
      this.#fileAvailable.delete(old.id);
      await this.#deps.store.remove(old.id).catch(() => undefined);
    }
  }

  // ── Source trouble and shutdown ────────────────────────────────────────────────────────────

  async #onSourceEnded(reason: SourceEndReason) {
    const active = this.#active;
    if (!active || this.#restarting || this.#stopping || this.#phase === 'starting' || reason === 'closed') return;
    this.#restarting = true;
    try {
      for (let attempt = 1; attempt <= SERVICE_POLICY.restartAttempts; attempt++) {
        await this.#deps.sleep(SERVICE_POLICY.restartDelayMs * attempt);
        if (this.#active !== active || this.#stopping) return;
        try { this.#noteOrigin(active, await this.#deps.source.start({ excludeOwnAudio: active.request.excludeOwnAudio })); return; }
        catch (error) { this.#deps.log(`Capture could not be restarted (attempt ${attempt}).`, error); }
      }
      await this.#autoStop(active, 'source_ended');
    } finally {
      this.#restarting = false;
    }
  }

  /**
   * The application is closing. A running recording keeps what it has and is offered for recovery
   * next time; a save in progress is stopped and offered again as well.
   */
  async shutdown(): Promise<void> {
    this.#disposed = true;
    this.#saveAbort.abort();
    const active = this.#active;
    if (active) {
      if (active.heartbeat) clearInterval(active.heartbeat);
      active.heartbeat = null;
      await this.#deps.source.stop().catch(() => undefined);
      this.#active = null;
      this.#syncMute();
      if (active.powerId !== null) { try { this.#deps.power.stop(active.powerId); } catch { /* best effort */ } }
      const tail = active.timeline.tail(this.#deps.now());
      if (tail > 0) this.#writeSilence(active, tail);
      await active.spool.close().catch(() => undefined);
      if (active.spool.dataBytes > 0) {
        const durationMs = framesToMs(active.timeline.frames, SESSION_FORMAT.sampleRate);
        await this.#deps.store.write({ ...active.journal, state: 'interrupted', durationMs, warning: active.warning }).catch(() => undefined);
      } else {
        await this.#deps.store.remove(active.id).catch(() => undefined);
      }
    }
    await this.#saving.catch(() => undefined);
    await this.#deps.source.stop().catch(() => undefined);
  }
}
