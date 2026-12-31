import type {
  Connection, CueEvent, DisplayMode, OverlayStyle, PauseReason, RealtimeErrorCode, RealtimePhase, RealtimeSnapshot, RealtimeStatus, SessionLimits, StartRequest,
} from '../../../src/realtime-subtitles/contract';
import { CueBook, unitsOf, type Cue, type CueUnit } from '../../../src/realtime-subtitles/cues';
import { hotwordsOf, parseGlossary } from '../../../src/realtime-subtitles/glossary';
import { sameLanguage } from '../../../src/realtime-subtitles/languages';
import type { PcmBlock } from '../audio-recorder/pcm';
import { SourceStartError, type PcmFrameSource } from '../audio-recorder/source';
import { SpeechError, type ServiceUrls, type SpeechResult, type SpeechSettings, type SpeechTask, type SpeechTaskHandlers } from './asr';
import { RealtimeError } from './errors';
import { Ledger, NO_USAGE } from './ledger';
import { FRAME_MS, SessionTime, SpeechPcm, TaskTimes, type SpeechFrame } from './pcm';
import { TranslationQueue } from './queue';
import { QwenMtTranslator, TaskModelTranslator, type Translator } from './translate';

/**
 * One session of realtime subtitles (design §8). It owns the state, the money and the order of things; what
 * captures, recognises, translates and shows is plugged in. Every callback of a task carries its epoch, so
 * that nothing old writes into something new.
 */

export const SERVICE_POLICY = Object.freeze({
  /** Sound kept while a connection is made; what is older is lost. */
  queueMs: 3000,
  /** Kept from before a sound that ends the quiet. */
  prerollMs: 500,
  /** About −70 dBFS: digital silence and nothing else. */
  quietPeak: 0.0003, quietMs: 30_000,
  /** What the connection may hold back before the sound waits here. */
  bufferedBytes: 64_000,
  reconnectMs: [1000, 2000, 4000, 8000, 15_000] as readonly number[],
  /** A task that lived this long starts the count again. */
  stableMs: 30_000,
  captureRetries: 3, captureRetryMs: 500,
  drainMs: 8000, tickMs: 500,
});

export interface ServiceDependencies {
  source: PcmFrameSource;
  createTask: (options: { url: string; apiKey: string; settings: SpeechSettings }, handlers: SpeechTaskHandlers) => SpeechTask;
  createTranslator?: (request: StartRequest, connection: { url: string; apiKey: string }) => Translator;
  resolveKey: (region: StartRequest['region']) => { apiKey: string; workspaceId: string } | 'missing' | 'unreadable';
  urls: (region: StartRequest['region'], workspaceId: string) => ServiceUrls;
  power: { start(): number; stop(id: number): void };
  /** A monotonic clock, ms. */
  now: () => number;
  epoch: () => number;
  newId: () => string;
  /** What the status says about things that live elsewhere. */
  surroundings: () => { connections: Connection[]; canSaveKey: boolean; overlay: OverlayStyle; preview: boolean; lockShortcut: string | null };
  emitStatus: (status: RealtimeStatus) => void;
  emitCues: (event: CueEvent) => void;
  log: (message: string, error?: unknown) => void;
}

interface Task { epoch: number; task: SpeechTask; times: TaskTimes; started: number | null; finishing: Promise<void> | null }
interface Session {
  id: string; startedAt: number; origin: number; request: StartRequest; key: { apiKey: string; urls: ServiceUrls };
  ledger: Ledger; queue: TranslationQueue; settings: SpeechSettings;
  pcm: SpeechPcm; time: SessionTime;
}

const middle = (values: number[]) => values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] : null;

export class RealtimeService {
  readonly #deps: ServiceDependencies;
  readonly #book = new CueBook();
  #phase: RealtimePhase = 'idle';
  #pauseReason: PauseReason | null = null;
  #error: RealtimeErrorCode | null = null;
  #translationError: RealtimeErrorCode | null = null;
  #display: DisplayMode = 'bilingual';
  #session: Session | null = null;
  #current: Task | null = null;
  readonly #ending = new Set<Task>();
  #epoch = 0;
  /** Changes with every start, pause, resume and stop: what waited for something older gives up. */
  #run = 0;
  #standby = false;
  #frames: (SpeechFrame & { at: number })[] = [];
  #audibleAt = 0;
  #level = 0;
  #activeMs = 0;
  #lostMs = 0;
  #reconnects = 0;
  #attempts = 0;
  #retry: ReturnType<typeof setTimeout> | null = null;
  #tick: ReturnType<typeof setInterval> | null = null;
  #power: number | null = null;
  #stopping: Promise<void> | null = null;
  #revision = 0;
  #sequence = 0;
  #speechLag: number[] = [];
  #translationLag: number[] = [];
  #disposed = false;

  constructor(dependencies: ServiceDependencies) {
    this.#deps = dependencies;
    dependencies.source.setBlockListener(block => this.#onBlock(block));
    dependencies.source.setEndListener(() => void this.#onCaptureEnd());
  }

  get busy() { return this.#phase !== 'idle'; }
  get #live() { return this.#phase === 'running' || this.#phase === 'reconnecting'; }

  // ── What the pages see ──

  status(): RealtimeStatus {
    const session = this.#session, request = session?.request;
    return {
      revision: this.#revision, phase: this.#phase, pauseReason: this.#phase === 'paused' ? this.#pauseReason : null, error: this.#error, standby: this.#standby && this.#phase === 'running',
      session: session && request ? { id: session.id, startedAt: session.startedAt, region: request.region, language: request.language, target: request.target, engine: request.engine, limits: session.ledger.limits } : null,
      display: this.#display, translationError: this.#translationError, activeMs: this.#activeMs, lostMs: this.#lostMs, reconnects: this.#reconnects, level: this.#live ? this.#level : 0,
      usage: session?.ledger.usage() ?? NO_USAGE, latency: { speechMs: middle(this.#speechLag), translationMs: middle(this.#translationLag) },
      waiting: session?.queue.waiting ?? 0, untranslated: this.#missing().length, trimmed: this.#book.trimmed, ...this.#deps.surroundings(),
    };
  }
  snapshot(): RealtimeSnapshot { return { status: this.status(), sequence: this.#sequence, cues: this.#book.all() }; }
  /** The last units, for the subtitle window. */
  recent(count: number): CueUnit[] { return unitsOf(this.#book.all().slice(-count * 4 - 4)).slice(-count); }
  cues(): Cue[] { return this.#book.all(); }
  /** Something in the surroundings changed. */
  notify() { this.#changed(); }

  #changed() {
    if (this.#disposed) return;
    this.#revision++;
    this.#deps.emitStatus(this.status());
  }
  #show(upsert: Cue[], removed: string[] = []) {
    if (this.#disposed || !upsert.length && !removed.length) return;
    // Later versions of the same cue are the ones that count.
    const latest = new Map(upsert.map(cue => [cue.id, this.#book.get(cue.id)]));
    this.#deps.emitCues({ sequence: ++this.#sequence, upsert: [...latest.values()].filter(cue => cue !== undefined), removed });
  }

  // ── Starting and stopping ──

  async start(request: StartRequest): Promise<void> {
    if (this.#phase !== 'idle' || this.#disposed) throw new RealtimeError('busy');
    const glossary = parseGlossary(request.glossary);
    if (glossary.issues.some(issue => issue.code === 'conflict')) throw new RealtimeError('glossary_conflict');
    if (request.engine === 'task-model' && request.display !== 'source' && !request.taskModel) throw new RealtimeError('task_model_missing');
    const key = this.#deps.resolveKey(request.region);
    if (typeof key === 'string') throw new RealtimeError(key === 'missing' ? 'key_missing' : 'key_unreadable');
    const run = ++this.#run;
    const removed = this.#book.all().map(cue => cue.id);
    for (const task of this.#ending) task.task.destroy();
    this.#session?.queue.close();
    this.#session = null;
    // The cues of the last session go with it; nothing is being said yet.
    this.#book.clear();
    this.#phase = 'starting';
    this.#pauseReason = this.#error = this.#translationError = null;
    this.#display = request.display;
    this.#activeMs = this.#lostMs = this.#reconnects = this.#attempts = this.#level = 0;
    this.#speechLag = [];
    this.#translationLag = [];
    const urls = this.#deps.urls(request.region, key.workspaceId);
    const ledger = new Ledger(request.limits, request.region, request.engine, request.taskModel?.price ?? null);
    const translator = this.#deps.createTranslator?.(request, { url: urls.translation, apiKey: key.apiKey }) ?? (request.engine === 'task-model'
      ? new TaskModelTranslator({ model: request.taskModel ?? { name: '', apiKey: '', modelKey: '', endpoint: '', apiFormat: 'chat_completions', price: { input: 0, output: 0 } }, source: request.language, target: request.target, scene: request.scene })
      : new QwenMtTranslator({ url: urls.translation, apiKey: key.apiKey, model: request.engine, source: request.language, target: request.target, scene: request.scene }));
    const id = this.#deps.newId();
    const session: Session = {
      id, startedAt: this.#deps.epoch(), origin: this.#deps.now(), request, key: { apiKey: key.apiKey, urls }, ledger,
      settings: { language: request.language, sentenceSilence: request.sentenceSilence, hotwords: hotwordsOf(glossary.terms) },
      pcm: new SpeechPcm(), time: new SessionTime(),
      queue: new TranslationQueue({
        book: this.#book, ledger, translator, terms: glossary.terms, language: request.target, now: this.#deps.now,
        emit: cues => { if (this.#session === session) this.#show(cues); },
        onHalt: code => { if (this.#session === session) { this.#translationError = code; this.#changed(); } },
        onBudget: () => { if (this.#session === session) this.#onTranslationLimit(); },
        onDone: cue => { if (this.#session === session) this.#measure(this.#translationLag, cue); },
      }),
    };
    this.#session = session;
    this.#show([], removed);
    this.#changed();
    try { await this.#open(run); }
    catch (error) {
      if (run !== this.#run) return;
      const failure = this.#codeOf(error);
      this.#run++;
      await this.#closeCapture();
      this.#dropTask();
      this.#phase = 'idle';
      this.#error = failure;
      this.#session = null;
      session.queue.close();
      this.#changed();
      throw new RealtimeError(failure, { cause: error });
    }
  }

  #codeOf(error: unknown): RealtimeErrorCode {
    if (error instanceof RealtimeError) return error.code;
    if (error instanceof SpeechError) return error.failure.code;
    if (error instanceof SourceStartError && error.code === 'permission_denied') return 'permission_denied';
    this.#deps.log('The sound could not be captured.', error);
    return 'capture_failed';
  }

  /** Capture first, so that nothing is sent when it is refused; then the connection. */
  async #open(run: number) {
    this.#frames = [];
    this.#standby = false;
    this.#audibleAt = this.#deps.now();
    this.#session!.pcm = new SpeechPcm();
    this.#session!.time.restart();
    await this.#deps.source.start({ excludeOwnAudio: true });
    if (run !== this.#run) return;
    this.#power ??= this.#deps.power.start();
    this.#tick ??= setInterval(() => this.#changed(), SERVICE_POLICY.tickMs);
    try { await this.#connect(run); }
    catch (error) {
      if (run !== this.#run) return;
      if (!(error instanceof SpeechError) || !error.failure.retryable) throw error;
      await new Promise(resolve => setTimeout(resolve, SERVICE_POLICY.reconnectMs[0]));
      if (run !== this.#run) return;
      await this.#connect(run);
    }
  }

  /** Opens the next recognition task; resolves when it takes sound. */
  async #connect(run: number): Promise<void> {
    const session = this.#session!;
    const epoch = ++this.#epoch;
    const times = new TaskTimes();
    const mine: Task = { epoch, times, started: null, finishing: null, task: null as unknown as SpeechTask };
    mine.task = this.#deps.createTask({ url: session.key.urls.speech, apiKey: session.key.apiKey, settings: session.settings }, {
      onResults: results => { if (this.#session === session) this.#onResults(mine, results); },
      onBilled: seconds => session.ledger.billed(epoch, seconds),
      onEnd: failure => this.#onTaskEnd(session, mine, failure),
    });
    this.#current = mine;
    try { await mine.task.start(); }
    catch (error) { if (this.#current === mine) this.#current = null; throw error; }
    if (run !== this.#run || this.#current !== mine) { mine.task.destroy(); return; }
    mine.started = this.#deps.now();
    this.#phase = 'running';
    this.#flush();
    this.#changed();
  }

  #onTaskEnd(session: Session, mine: Task, failure: SpeechError | null) {
    session.ledger.endSpeech(mine.epoch, failure === null);
    this.#ending.delete(mine);
    if (this.#session !== session) return;
    this.#show(this.#book.endEpoch(mine.epoch));
    if (this.#current !== mine) { this.#changed(); return; }
    this.#current = null;
    if (!this.#live) return;
    if (mine.started !== null && this.#deps.now() - mine.started >= SERVICE_POLICY.stableMs) this.#attempts = 0;
    this.#reconnect(failure ?? new SpeechError({ code: 'server', retryable: true }));
  }

  #reconnect(failure: SpeechError) {
    const run = this.#run;
    if (!failure.failure.retryable || this.#attempts >= SERVICE_POLICY.reconnectMs.length) { void this.pause('connection', failure.failure.code); return; }
    const wait = SERVICE_POLICY.reconnectMs[this.#attempts++] * (0.85 + Math.random() * 0.3);
    this.#phase = 'reconnecting';
    this.#reconnects++;
    this.#changed();
    this.#retry = setTimeout(() => {
      this.#retry = null;
      if (run !== this.#run) return;
      this.#connect(run).catch(error => {
        if (run !== this.#run) return;
        this.#reconnect(error instanceof SpeechError ? error : new SpeechError({ code: 'network', retryable: true }));
      });
    }, wait);
  }

  /** No more sound for this task; its last results still come. */
  #finishTask(): Promise<void> {
    const mine = this.#current;
    this.#current = null;
    if (!mine) return Promise.resolve();
    if (mine.started === null) { mine.task.destroy(); return Promise.resolve(); }
    this.#ending.add(mine);
    return mine.finishing = mine.task.finish().catch(error => this.#deps.log('A task did not finish.', error));
  }
  #dropTask() { const mine = this.#current; this.#current = null; mine?.task.destroy(); }

  async #closeCapture() {
    if (this.#retry) { clearTimeout(this.#retry); this.#retry = null; }
    if (this.#tick) { clearInterval(this.#tick); this.#tick = null; }
    if (this.#power !== null) { this.#deps.power.stop(this.#power); this.#power = null; }
    await this.#deps.source.stop().catch(error => this.#deps.log('The capture did not stop cleanly.', error));
  }

  /** Nothing is captured, sent or asked for until the user goes on. */
  async pause(reason: PauseReason = 'user', error: RealtimeErrorCode | null = null): Promise<void> {
    if (!this.#live) { if (reason === 'user') throw new RealtimeError('not_running'); if (this.#phase === 'starting') await this.stop(); return; }
    this.#run++;
    this.#flush();
    this.#phase = 'paused';
    this.#pauseReason = reason;
    this.#error = error;
    this.#standby = false;
    this.#frames = [];
    this.#session!.queue.skipWaiting(reason === 'budget' ? 'budget_reached' : null);
    const finishing = this.#finishTask();
    const closing = this.#closeCapture();
    this.#changed();
    await closing;
    void finishing;
  }

  async resume(limits: SessionLimits): Promise<void> {
    const session = this.#session;
    if (this.#phase !== 'paused' || !session) throw new RealtimeError('not_running');
    session.ledger.limits = limits;
    if (session.ledger.budgetReached) { this.#changed(); throw new RealtimeError('budget_reached'); }
    if (this.#activeMs >= limits.minutes * 60_000) { this.#changed(); throw new RealtimeError('duration_reached'); }
    const run = ++this.#run;
    const { pauseReason, error } = { pauseReason: this.#pauseReason, error: this.#error };
    this.#phase = 'starting';
    this.#pauseReason = this.#error = null;
    this.#attempts = 0;
    this.#changed();
    try { await this.#open(run); }
    catch (failure) {
      if (run !== this.#run) return;
      const code = this.#codeOf(failure);
      this.#run++;
      await this.#closeCapture();
      this.#dropTask();
      this.#phase = 'paused';
      this.#pauseReason = failure instanceof SpeechError ? 'connection' : failure instanceof SourceStartError ? 'capture' : pauseReason ?? 'user';
      this.#error = code ?? error;
      this.#changed();
      throw new RealtimeError(code, { cause: failure });
    }
  }

  stop(): Promise<void> {
    if (this.#phase === 'idle') return Promise.resolve();
    return this.#stopping ??= this.#stop().finally(() => { this.#stopping = null; });
  }
  async #stop() {
    this.#run++;
    const session = this.#session;
    this.#flush();
    this.#phase = 'stopping';
    this.#pauseReason = null;
    this.#standby = false;
    this.#frames = [];
    session?.queue.skipWaiting();
    const finishing = this.#finishTask();
    this.#changed();
    await this.#closeCapture();
    await Promise.all([finishing, ...[...this.#ending].map(task => task.finishing)]);
    await session?.queue.drain(SERVICE_POLICY.drainMs);
    if (this.#disposed) return;
    this.#phase = 'idle';
    // A session that heard nothing and was cancelled while it began leaves nothing behind.
    if (this.#activeMs === 0 && !this.#book.size) this.#session = null;
    this.#changed();
  }

  /** The application quits: nothing is waited for but the capture. */
  async shutdown(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#run++;
    this.#phase = 'idle';
    this.#session?.queue.close();
    this.#dropTask();
    for (const task of this.#ending) task.task.destroy();
    await this.#closeCapture();
  }

  // ── Sound ──

  #onBlock(block: PcmBlock) {
    const session = this.#session;
    if (!session || !this.#live && this.#phase !== 'starting') return;
    const now = this.#deps.now(), frames = session.pcm.push(block);
    let level = 0;
    frames.forEach((frame, index) => {
      const { at, missing } = session.time.place(now - session.origin - (frames.length - 1 - index) * FRAME_MS);
      this.#lostMs += Math.round(missing);
      this.#activeMs += FRAME_MS;
      level = Math.max(level, frame.peak);
      if (frame.peak >= SERVICE_POLICY.quietPeak) this.#audibleAt = now;
      this.#frames.push({ ...frame, at });
    });
    if (!frames.length) return;
    this.#level = Math.max(level, this.#level * 0.7);
    const keep = (this.#standby ? SERVICE_POLICY.prerollMs : SERVICE_POLICY.queueMs) / FRAME_MS;
    if (this.#frames.length > keep) {
      const dropped = this.#frames.splice(0, this.#frames.length - keep);
      // Quiet that nobody listens to is not lost.
      if (!this.#standby) this.#lostMs += dropped.length * FRAME_MS;
    }
    if (this.#phase === 'starting') return;
    if (this.#activeMs >= session.ledger.limits.minutes * 60_000) { void this.pause('duration', 'duration_reached'); return; }
    if (this.#standby) {
      if (this.#audibleAt !== now) return;
      this.#standby = false;
      const run = this.#run;
      this.#connect(run).catch(error => { if (run === this.#run) this.#reconnect(error instanceof SpeechError ? error : new SpeechError({ code: 'network', retryable: true })); });
      return;
    }
    this.#flush();
    if (this.#phase === 'running' && this.#current?.started != null && now - this.#audibleAt >= SERVICE_POLICY.quietMs) {
      this.#standby = true;
      this.#frames = [];
      void this.#finishTask();
      this.#changed();
    }
  }

  #flush() {
    const session = this.#session, mine = this.#current;
    if (!session || !mine || mine.started === null) return;
    while (this.#frames.length && mine.task.buffered < SERVICE_POLICY.bufferedBytes) {
      if (!session.ledger.sendFrame(mine.epoch)) {
        // Reached while pausing or stopping: what is left is not sent.
        this.#frames = [];
        if (this.#live) void this.pause('budget', 'budget_reached');
        return;
      }
      const frame = this.#frames.shift()!;
      mine.times.add(frame.at);
      mine.task.send(frame.data);
    }
  }

  async #onCaptureEnd() {
    if (!this.#live) return;
    const run = this.#run;
    for (let attempt = 1; attempt <= SERVICE_POLICY.captureRetries; attempt++) {
      await new Promise(resolve => setTimeout(resolve, SERVICE_POLICY.captureRetryMs * attempt));
      if (run !== this.#run) return;
      try { await this.#deps.source.start({ excludeOwnAudio: true }); return; }
      catch (error) { this.#deps.log(`The capture could not be brought back (${attempt}).`, error); }
    }
    if (run === this.#run) await this.pause('capture', 'capture_ended');
  }

  // ── Sentences and translations ──

  #onResults(mine: Task, results: SpeechResult[]) {
    const upsert: Cue[] = [], removed: string[] = [], settled: Cue[] = [];
    for (const result of results) {
      const change = this.#book.accept({ ...result, epoch: mine.epoch, beginMs: mine.times.toSession(result.beginMs), endMs: mine.times.toSession(result.endMs, true) });
      if (!change) continue;
      removed.push(...change.removed);
      if (change.cue) { upsert.push(change.cue); if (change.cue.status === 'final') settled.push(change.cue); }
    }
    this.#show(upsert, removed);
    for (const cue of settled) {
      this.#measure(this.#speechLag, cue);
      if (this.#live && this.#display !== 'source' && this.#translatable(cue)) this.#session!.queue.add(cue);
    }
  }

  #measure(into: number[], cue: Cue) {
    const last = this.#book.members(cue.id).at(-1) ?? cue;
    if (last.endMs === null) return;
    into.push(Math.max(0, Math.round(this.#deps.now() - this.#session!.origin - last.endMs)));
    if (into.length > 20) into.shift();
  }

  #translatable(cue: Cue): boolean {
    const request = this.#session?.request;
    if (!request || cue.status !== 'final' || cue.unit !== cue.id || sameLanguage(request.language, request.target)) return false;
    // What was heard in the target language already is what the user wants to read.
    return cue.language === null || cue.language !== request.target.split('-')[0];
  }
  #missing(): string[] {
    return this.#session ? this.#book.all().filter(cue => this.#translatable(cue) && (!cue.translation || cue.translation.state === 'failed' || cue.translation.state === 'skipped')).map(cue => cue.id) : [];
  }

  #onTranslationLimit() {
    const session = this.#session!;
    if (session.request.engine === 'task-model') session.queue.halt('token_limit_reached');
    else if (this.#live) void this.pause('budget', 'budget_reached');
    else { session.queue.skipWaiting('budget_reached'); this.#translationError = 'budget_reached'; this.#changed(); }
  }

  setDisplay(display: DisplayMode) {
    if (display === this.#display) return;
    const request = this.#session?.request;
    if (this.busy && display !== 'source' && request?.engine === 'task-model' && !request.taskModel) throw new RealtimeError('task_model_missing');
    this.#display = display;
    // Only what is said from now on is translated, or no longer.
    if (display === 'source') this.#session?.queue.skipWaiting();
    this.#changed();
  }

  /** The user asks for one translation, or for all that are missing. */
  translate(unit: string | null): number {
    const session = this.#session;
    if (!session) throw new RealtimeError('nothing_to_translate');
    if (session.request.engine === 'task-model' && !session.request.taskModel) throw new RealtimeError('task_model_missing');
    if (this.#phase === 'stopping') throw new RealtimeError('busy');
    const missing = this.#missing(), ids = unit === null ? missing : missing.filter(id => id === unit);
    if (!ids.length) throw new RealtimeError('nothing_to_translate');
    this.#translationError = null;
    const asked = session.queue.ask(ids);
    this.#changed();
    return asked;
  }

  clear() {
    this.#show([], this.#book.clear());
    if (!this.busy) { this.#session?.queue.close(); this.#session = null; this.#error = this.#translationError = null; }
    this.#changed();
  }
}
