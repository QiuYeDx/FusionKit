import { open, lstat, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import {
  SCREEN_LIMITS, SCREEN_SHORTCUTS, type ScreenErrorCode, type ScreenItem, type ScreenPhase, type ScreenProgress, type ScreenShortcut, type ScreenSnapshot, type ScreenStart,
} from '../../../src/screen-recorder/contract';
import { recordingIdentity } from '../audio-recorder/ownership';
import { givenName, recordingBaseName, renamePublished } from '../audio-recorder/service';
import { ScreenRecorderError } from './errors';
import type { ScreenCapture } from './host';
import type { Saved } from './save';
import type { ScreenJournal, ScreenStore } from './store';

/**
 * The screen recorder's state (docs/features/screen-recorder/design.md §5): one recording at a time, saved in the
 * background, and the list of earlier ones. The capture, the window, the shortcuts and the clock come from
 * outside, so that every path runs in a unit test.
 */
export interface ServiceDependencies {
  capture: ScreenCapture;
  store: ScreenStore;
  save: (source: string, journal: ScreenJournal, signal: AbortSignal) => Promise<Saved>;
  outputDirectory: () => { path: string; isDefault: boolean };
  screenAccess: () => ScreenSnapshot['screenAccess'];
  /** Takes the application off the screen; false when it was not on it. */
  window: { minimize(): boolean; restore(): void };
  /** The key that starts a recording; it lives outside the recording. */
  startKeys: () => Pick<ScreenSnapshot['shortcuts'], 'start' | 'region'>;
  /** Registers one key for as long as a recording runs; null when another program holds it. */
  shortcuts: { register(accelerator: string, run: () => void): boolean; unregister(accelerator: string): void };
  power: { start(): number; stop(id: number): void };
  freeBytes: (directory: string) => Promise<number>;
  newId: () => string;
  now: () => number;
  sleep: (milliseconds: number) => Promise<void>;
  emit: (snapshot: ScreenSnapshot) => void;
  emitProgress: (progress: ScreenProgress) => void;
  log: (message: string, error?: unknown) => void;
}

const HEARTBEAT_MS = 5000;
/** How long a window takes to leave the screen. */
const LEAVE_MS = 700;
/** A shorter stretch of slow capture is not worth a word. */
const SLOW_CAPTURE_MS = 5000;

/** Of what the recording and the saving have to say, the graver. */
const graver = (recorded: ScreenErrorCode | null, saved: ScreenErrorCode | null) =>
  recorded === 'capture_slow' || recorded === 'frames_reduced' && saved === 'picture_incomplete' ? saved ?? recorded : recorded ?? saved;

interface Active {
  journal: ScreenJournal;
  file: FileHandle;
  /** Pieces are written in order; a failed write ends the recording and keeps what is there. */
  writes: Promise<void>;
  bytes: number;
  recordedMs: number;
  /** The encoder could not keep up at some point. */
  slowed: boolean;
  /** How long the system delivered clearly fewer pictures than asked for. */
  slowCaptureMs: number;
  broken: ScreenErrorCode | null;
  powerId: number | null;
  heartbeat: ReturnType<typeof setInterval> | null;
}

export class ScreenRecorderService {
  readonly #deps: ServiceDependencies;
  readonly #journals = new Map<string, ScreenJournal>();
  readonly #available = new Map<string, boolean>();
  #revision = 0;
  #phase: ScreenPhase = 'idle';
  #countdown: number | null = null;
  #active: Active | null = null;
  #info: ScreenSnapshot['active'] = null;
  /** Files that are being renamed or moved to the trash. */
  readonly #held = new Set<string>();
  #lowDisk = false;
  #keys: Record<ScreenShortcut, string | null> = { stop: null, pause: null };
  /** Set while a start is under way; ending it makes the start give up at its next step. */
  #starting: { cancelled: boolean; lost: boolean } | null = null;
  #ending: Promise<void> | null = null;
  #minimized = false;
  #saving: Promise<void> = Promise.resolve();
  readonly #saveAbort = new AbortController();
  #disposed = false;

  constructor(deps: ServiceDependencies) {
    this.#deps = deps;
    deps.capture.onChunk = data => this.#write(data);
    deps.capture.onProgress = progress => {
      const active = this.#active;
      if (!active || (this.#phase !== 'recording' && this.#phase !== 'paused')) return;
      if (progress.captureSlow) active.slowCaptureMs += Math.max(0, progress.recordedMs - active.recordedMs);
      active.recordedMs = progress.recordedMs;
      active.slowed ||= progress.slowedTo !== null;
      deps.emitProgress({ ...progress, bytes: active.bytes });
      const limit = this.#info?.stopAfterMs;
      if (limit && progress.recordedMs >= limit) void this.#end(null).catch(error => deps.log('The recording could not be ended.', error));
    };
    deps.capture.onLost = () => {
      // Lost before it began, during the countdown for example: the start fails and says so.
      if (this.#starting) { this.#starting.lost = true; this.#cancelStart(); return; }
      void this.#end('source_ended').catch(error => deps.log('The recording could not be ended.', error));
    };
  }

  get busy(): boolean { return this.#phase !== 'idle'; }

  /** Finds what earlier runs left: a recording that was cut off is offered for recovery. */
  async initialize(): Promise<void> {
    for (const id of await this.#deps.store.list()) {
      try {
        const known = await this.#deps.store.read(id);
        if (known?.state === 'published') { this.#journals.set(id, known); continue; }
        const captured = await this.#deps.store.captured(id);
        if (!captured) { await this.#deps.store.remove(id); continue; }
        // The application was closed in good order while this was recorded or saved: finish what it began.
        if (known?.state === 'saving') { this.#journals.set(id, known); this.#enqueue(known); continue; }
        const journal: ScreenJournal = known
          ? { ...known, container: captured.container, state: known.state === 'failed' ? 'failed' : 'interrupted' }
          : { version: 1, id, state: 'interrupted', createdAt: captured.modified, container: captured.container, audio: 'aac', width: 0, height: 0, durationMs: 0,
            sourceName: '', baseName: recordingBaseName('Screen recording', captured.modified), outputDirectory: this.#deps.outputDirectory().path,
            publishedPath: null, sizeBytes: null, failure: null, warning: null };
        this.#journals.set(id, journal);
        await this.#deps.store.write(journal);
      } catch (error) { this.#deps.log(`The recording ${id} could not be read.`, error); }
    }
    await this.refresh();
  }

  /** Looks again which saved files are still there. */
  async refresh(): Promise<void> {
    await Promise.all([...this.#journals.values()].map(async ({ id, publishedPath }) => {
      this.#available.set(id, !!publishedPath && await lstat(publishedPath).then(info => info.isFile(), () => false));
    }));
  }

  snapshot(): ScreenSnapshot {
    const output = this.#deps.outputDirectory();
    const running = this.#active?.journal.id;
    return {
      revision: ++this.#revision, phase: this.#phase, activeId: running ?? null, countdown: this.#countdown, active: this.#info, lowDisk: this.#lowDisk,
      screenAccess: this.#deps.screenAccess(), shortcuts: { ...this.#keys, ...this.#deps.startKeys() },
      outputDirectory: { displayName: path.basename(output.path) || output.path, isDefault: output.isDefault },
      recordings: [...this.#journals.values()].filter(journal => journal.id !== running).sort((a, b) => b.createdAt - a.createdAt).map(journal => this.#item(journal)),
    };
  }
  notify() { if (!this.#disposed) this.#deps.emit(this.snapshot()); }

  #item(journal: ScreenJournal): ScreenItem {
    return {
      id: journal.id, status: journal.state === 'published' ? 'done' : journal.state === 'recording' ? 'saving' : journal.state,
      fileName: journal.publishedPath ? path.basename(journal.publishedPath) : `${journal.baseName}.${journal.container}`,
      sourceName: journal.sourceName, width: journal.width, height: journal.height, durationMs: journal.durationMs, sizeBytes: journal.sizeBytes,
      createdAt: journal.createdAt, hasSound: journal.audio !== null, failure: journal.failure, warning: journal.warning, fileAvailable: this.#available.get(journal.id) ?? false,
    };
  }

  #enter(phase: ScreenPhase) { this.#phase = phase; this.notify(); }

  // ── Recording ──────────────────────────────────────────────────────────────────────────────────

  async start(request: ScreenStart, source: { id: string; name: string }, microphone: string | null, minimizedForSelection = false): Promise<void> {
    if (this.#phase !== 'idle' || this.#disposed) throw new ScreenRecorderError('busy', 'A recording is running.');
    this.#minimized = minimizedForSelection;
    const attempt = this.#starting = { cancelled: false, lost: false };
    const check = () => { if (attempt.cancelled) throw new ScreenRecorderError('busy', 'The start was cancelled.'); };
    this.#enter('starting');
    const id = this.#deps.newId();
    let created = false;
    try {
      const output = this.#deps.outputDirectory().path;
      const acquired = await this.#deps.capture.acquire({ source, region: request.region, systemSound: request.systemSound, microphoneId: request.microphoneId,
        resolution: request.resolution, fps: request.fps, quality: request.quality });
      check();
      const createdAt = this.#deps.now();
      const journal: ScreenJournal = {
        version: 1, id, state: 'recording', createdAt, container: acquired.container, audio: acquired.audio, width: acquired.width, height: acquired.height, durationMs: 0,
        sourceName: source.name.slice(0, 300), baseName: recordingBaseName(request.namePrefix, createdAt), outputDirectory: output,
        publishedPath: null, sizeBytes: null, failure: null, warning: null,
      };
      try { await this.#deps.store.create(journal); }
      catch (error) { throw new ScreenRecorderError((error as NodeJS.ErrnoException).code === 'ENOSPC' ? 'disk_space_low' : 'save_failed', 'The recording could not be prepared.', { cause: error }); }
      created = true;
      if (await this.#free(id) < SCREEN_LIMITS.reserveBytes * 2) throw new ScreenRecorderError('disk_space_low', 'The disk is full.');
      this.#info = { sourceName: journal.sourceName, width: acquired.width, height: acquired.height, fps: request.fps, systemSound: request.systemSound, microphone, microphoneMuted: false,
        stopAfterMs: request.stopAfter ? request.stopAfter * 60_000 : null };
      const leave = async () => {
        if (!request.minimize || this.#minimized) return;
        this.#minimized = this.#deps.window.minimize();
        if (this.#minimized) await this.#deps.sleep(LEAVE_MS);
      };
      if (request.countdown) {
        for (let left: number = request.countdown; left > 0; left--) {
          this.#countdown = left;
          this.#enter('countdown');
          // The window leaves during the last second, so that its way out is not recorded.
          const gone = left === 1 ? leave() : Promise.resolve();
          await Promise.all([this.#deps.sleep(1000), gone]);
          check();
        }
        this.#countdown = null;
      } else { await leave(); check(); }
      const file = await open(this.#deps.store.capture(journal), 'wx');
      // Cancelled while the file was being opened: nothing owns it yet.
      if (attempt.cancelled) { await file.close(); check(); }
      const active: Active = this.#active = { journal, file, writes: Promise.resolve(), bytes: 0, recordedMs: 0, slowed: false, slowCaptureMs: 0, broken: null, powerId: null, heartbeat: null };
      try { active.powerId = this.#deps.power.start(); } catch (error) { this.#deps.log('The sleep blocker could not start.', error); }
      active.heartbeat = setInterval(() => { void this.#beat(active); }, HEARTBEAT_MS);
      this.#takeKeys();
      this.#starting = null;
      this.#deps.capture.begin();
      this.#enter('recording');
    } catch (error) {
      this.#starting = null;
      this.#deps.capture.close();
      if (created) await this.#deps.store.remove(id).catch(problem => this.#deps.log('An unused recording could not be removed.', problem));
      this.#rest();
      if (attempt.lost) throw new ScreenRecorderError('source_ended', 'The picture ended before the recording began.');
      // The user asked for it: not a failure.
      if (attempt.cancelled) return;
      throw error instanceof ScreenRecorderError ? error : new ScreenRecorderError('capture_failed', 'The recording did not start.', { cause: error });
    }
  }

  #free(id: string) { return this.#deps.freeBytes(this.#deps.store.directory(id)).catch(() => Infinity); }

  #write(data: Uint8Array) {
    const active = this.#active;
    if (!active) return;
    active.writes = active.writes.then(async () => {
      if (active.broken) return;
      try {
        for (let offset = 0; offset < data.byteLength;) {
          const { bytesWritten } = await active.file.write(data, offset, data.byteLength - offset);
          if (!bytesWritten) throw new Error('No progress.');
          offset += bytesWritten;
        }
        active.bytes += data.byteLength;
      } catch (error) {
        this.#deps.log('The recording could not be written.', error);
        active.broken = (error as NodeJS.ErrnoException).code === 'ENOSPC' ? 'disk_space_low' : 'save_failed';
        void this.#end(active.broken).catch(() => undefined);
      }
    });
  }

  /** Keeps the journal close to the truth in case of a crash, and leaves the disk room for saving. */
  async #beat(active: Active) {
    const free = await this.#free(active.journal.id);
    if (this.#active !== active || this.#ending) return;
    active.journal = { ...active.journal, durationMs: active.recordedMs };
    void this.#deps.store.write(active.journal).catch(error => this.#deps.log('The journal could not be written.', error));
    if (free < active.bytes + SCREEN_LIMITS.reserveBytes) { void this.#end('disk_space_low').catch(() => undefined); return; }
    const low = free < active.bytes + SCREEN_LIMITS.lowDiskBytes;
    if (low !== this.#lowDisk) { this.#lowDisk = low; this.notify(); }
  }

  pause() {
    if (this.#phase !== 'recording') throw new ScreenRecorderError('not_recording', 'Nothing is being recorded.');
    this.#deps.capture.pause();
    this.#enter('paused');
  }
  resume() {
    if (this.#phase !== 'paused') throw new ScreenRecorderError('not_recording', 'The recording is not paused.');
    this.#deps.capture.resume();
    this.#enter('recording');
  }

  /** The microphone stays open while it is muted, so that it is back at once. */
  mute(muted: boolean) {
    if (!this.#active || this.#ending || !this.#info || this.#info.microphone === null) throw new ScreenRecorderError('not_recording', 'No microphone is being recorded.');
    this.#deps.capture.mute(muted);
    this.#info = { ...this.#info, microphoneMuted: muted };
    this.notify();
  }

  /** Ends the recording and saves it; before it has begun, calls it off. */
  async stop(): Promise<void> {
    if (this.#starting) { this.#cancelStart(); return; }
    if (this.#ending) return this.#ending;
    if (!this.#active) throw new ScreenRecorderError('not_recording', 'Nothing is being recorded.');
    await this.#end(null);
  }

  #cancelStart() {
    if (!this.#starting) return;
    this.#starting.cancelled = true;
    // Whatever the start is waiting for ends now.
    this.#deps.capture.close();
  }

  #end(warning: ScreenErrorCode | null, keep = true): Promise<void> {
    const active = this.#active;
    if (!active) return this.#ending ?? Promise.resolve();
    return this.#ending ??= (async () => {
      if (active.heartbeat) clearInterval(active.heartbeat);
      this.#releaseKeys();
      this.#enter('stopping');
      const duration = keep ? await this.#deps.capture.stop() : null;
      this.#deps.capture.close();
      await active.writes;
      await active.file.close().catch(error => this.#deps.log('The capture could not be closed.', error));
      if (active.powerId !== null) { try { this.#deps.power.stop(active.powerId); } catch { /* best effort */ } }
      this.#active = null;
      const { journal } = active;
      if (!keep) await this.#deps.store.remove(journal.id).catch(error => this.#deps.log('The discarded recording could not be removed.', error));
      else {
        const next: ScreenJournal = { ...journal, durationMs: duration || active.recordedMs, warning: active.broken ?? warning ?? (active.slowed ? 'frames_reduced' : active.slowCaptureMs >= Math.max(SLOW_CAPTURE_MS, active.recordedMs / 4) ? 'capture_slow' : null),
          state: active.bytes ? 'saving' : 'failed', failure: active.bytes ? null : 'empty_recording' };
        this.#journals.set(journal.id, next);
        await this.#deps.store.write(next).catch(error => this.#deps.log('The journal could not be written.', error));
        if (next.state === 'saving') this.#enqueue(next);
      }
    })().finally(() => { this.#ending = null; this.#rest(); });
  }

  /** Back to idle, with the window where it was. */
  #rest() {
    this.#countdown = null;
    this.#info = null;
    this.#lowDisk = false;
    if (this.#minimized) { this.#minimized = false; if (!this.#disposed) this.#deps.window.restore(); }
    this.#enter('idle');
  }

  async discard(): Promise<void> {
    if (this.#starting) { this.#cancelStart(); return; }
    if (!this.#active || this.#ending) throw new ScreenRecorderError('not_recording', 'Nothing is being recorded.');
    await this.#end(null, false);
  }

  #takeKeys() {
    const run: Record<ScreenShortcut, () => void> = {
      stop: () => { void this.stop().catch(error => this.#deps.log('The stop shortcut failed.', error)); },
      pause: () => { if (this.#phase === 'recording') this.pause(); else if (this.#phase === 'paused') this.resume(); },
    };
    const take = (action: ScreenShortcut) => {
      try { return this.#deps.shortcuts.register(SCREEN_SHORTCUTS[action], run[action]) ? SCREEN_SHORTCUTS[action] : null; }
      catch (error) { this.#deps.log(`The ${action} shortcut could not be registered.`, error); return null; }
    };
    this.#keys = { stop: take('stop'), pause: take('pause') };
  }
  #releaseKeys() {
    for (const key of Object.values(this.#keys)) if (key) { try { this.#deps.shortcuts.unregister(key); } catch (error) { this.#deps.log('A shortcut could not be released.', error); } }
    this.#keys = { stop: null, pause: null };
  }

  // ── Saving ─────────────────────────────────────────────────────────────────────────────────────

  /** One file at a time: copying two large ones at once is slower than one after the other. */
  #enqueue(journal: ScreenJournal) {
    this.#saving = this.#saving.then(() => this.#save(journal)).catch(error => this.#deps.log('Saving failed unexpectedly.', error));
  }

  async #save(journal: ScreenJournal): Promise<void> {
    if (this.#disposed) return;
    let next: ScreenJournal;
    try {
      const saved = await this.#deps.save(this.#deps.store.capture(journal), journal, this.#saveAbort.signal);
      next = { ...journal, state: 'published', publishedPath: saved.filePath, identity: saved.identity, sizeBytes: saved.sizeBytes, savedAt: this.#deps.now(),
        durationMs: saved.durationMs ?? journal.durationMs, failure: null, warning: graver(journal.warning, saved.warning) };
      this.#available.set(journal.id, true);
    } catch (error) {
      // The application is closing: the next run finds the capture and offers it again.
      if (this.#disposed) return;
      this.#deps.log('A recording could not be saved.', error);
      next = { ...journal, state: 'failed', failure: error instanceof ScreenRecorderError ? error.code : 'save_failed' };
    }
    try {
      await this.#deps.store.write(next);
      // Only once the journal says where the file is may the capture go.
      if (next.state === 'published') await this.#deps.store.removeCapture(next);
    } catch (error) { this.#deps.log('The journal of a saved recording could not be written.', error); }
    this.#journals.set(next.id, next);
    await this.#trim();
    this.notify();
  }

  /** The list keeps the newest finished ones; those that still need the user always stay. */
  async #trim() {
    const finished = [...this.#journals.values()].filter(journal => journal.state === 'published')
      .sort((a, b) => (b.savedAt ?? b.createdAt) - (a.savedAt ?? a.createdAt));
    for (const { id } of finished.slice(SCREEN_LIMITS.historyItems)) await this.#forget(id);
  }
  async #forget(id: string) {
    await this.#deps.store.remove(id);
    this.#journals.delete(id);
    this.#available.delete(id);
  }

  #known(id: string): ScreenJournal {
    const journal = this.#journals.get(id);
    if (!journal) throw new ScreenRecorderError('not_found', 'The recording is unknown.');
    return journal;
  }

  /** Saves a recording that failed or was cut off, into the folder chosen now. */
  async recover(id: string): Promise<void> {
    const journal = this.#known(id);
    if (journal.state !== 'failed' && journal.state !== 'interrupted') throw new ScreenRecorderError('busy', 'The recording cannot be recovered now.');
    const next: ScreenJournal = { ...journal, state: 'saving', failure: null, outputDirectory: this.#deps.outputDirectory().path };
    this.#journals.set(id, next);
    this.notify();
    await this.#deps.store.write(next).catch(error => this.#deps.log('The journal could not be written.', error));
    this.#enqueue(next);
  }

  /** A finished recording leaves the list and its file stays; an unfinished one is deleted with what was captured. */
  async remove(id: string): Promise<void> {
    if (this.#known(id).state === 'saving' || this.#held.has(id)) throw new ScreenRecorderError('busy', 'The recording is being saved.');
    await this.#forget(id);
    this.notify();
  }

  async clearFinished(): Promise<number> {
    const finished = [...this.#journals.values()].filter(journal => journal.state === 'published');
    for (const { id } of finished) await this.#forget(id);
    this.notify();
    return finished.length;
  }

  /** The saved file, which must still be a plain file. */
  async file(id: string): Promise<string> {
    const { publishedPath } = this.#known(id);
    const info = publishedPath ? await lstat(publishedPath).catch(() => null) : null;
    if (!publishedPath || !info?.isFile()) {
      if (this.#available.get(id)) { this.#available.set(id, false); this.notify(); }
      throw new ScreenRecorderError('not_found', 'The file is no longer there.');
    }
    return publishedPath;
  }

  async trash(id: string, move: (file: string) => Promise<void>): Promise<void> {
    await this.#hold(id, async (file, identity) => {
      if (await recordingIdentity(file).catch(() => null) !== identity) throw new ScreenRecorderError('file_changed', 'The file is not the one that was saved.');
      try { await move(file); } catch (error) { throw new ScreenRecorderError('trash_failed', 'The file could not be moved.', { cause: error }); }
      await this.#forget(id);
    });
  }

  /** Gives the file another name in its folder; never takes the place of another file. */
  async rename(id: string, text: string): Promise<string> {
    const baseName = givenName(text);
    if (!baseName) throw new ScreenRecorderError('invalid_request', 'No usable name.');
    return this.#hold(id, async (file, identity) => {
      const target = path.join(path.dirname(file), baseName + path.extname(file));
      if (target === file) return path.basename(file);
      let renamed: string;
      try { renamed = await renamePublished(file, target, identity); }
      catch (error) {
        const code = (error as { code?: unknown }).code;
        throw new ScreenRecorderError(code === 'name_taken' || code === 'EEXIST' ? 'name_taken' : code === 'file_changed' ? 'file_changed' : 'rename_failed', 'The file keeps its name.', { cause: error });
      }
      const next: ScreenJournal = { ...this.#known(id), baseName, publishedPath: target, identity: renamed };
      this.#journals.set(id, next);
      await this.#deps.store.write(next);
      return path.basename(target);
    });
  }

  /** One change to a saved file at a time. */
  async #hold<T>(id: string, work: (file: string, identity: string) => Promise<T>): Promise<T> {
    const file = await this.file(id);
    if (this.#held.has(id)) throw new ScreenRecorderError('busy', 'The file is being changed.');
    this.#held.add(id);
    try {
      const { identity } = this.#known(id);
      if (!identity) throw new ScreenRecorderError('file_changed', 'The file cannot be told from another.');
      return await work(file, identity);
    } finally { this.#held.delete(id); this.notify(); }
  }

  /** Ends a running recording and keeps it for the next run, which saves it. */
  async shutdown(): Promise<void> {
    this.#disposed = true;
    this.#saveAbort.abort();
    this.#cancelStart();
    await this.#end(null).catch(error => this.#deps.log('The recording could not be ended.', error));
    await this.#saving;
    this.#releaseKeys();
    this.#deps.capture.close();
  }
}
