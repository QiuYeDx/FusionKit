import type { RealtimeErrorCode } from '../../../src/realtime-subtitles/contract';
import { joinSentences, type Cue, type CueBook, type Translation } from '../../../src/realtime-subtitles/cues';
import type { GlossaryTerm } from '../../../src/realtime-subtitles/glossary';
import { matchTerms } from '../../../src/realtime-subtitles/glossary';
import type { Ledger } from './ledger';
import { TranslationError, type Translator } from './translate';

export const QUEUE_POLICY = Object.freeze({
  /** The account may send 60 a minute. */
  parallel: 2, perMinute: 50, burst: 5,
  /** Behind by more than this, the oldest sentences are left out: the subtitles stay with the picture. */
  waiting: 12,
  /** Short sentences that wait anyway are translated together. */
  mergeGapMs: 1500, mergeCharacters: 60, mergeCues: 4,
  retries: 2, retryMs: 800, context: 3,
});

export interface QueueDependencies {
  book: CueBook; ledger: Ledger; translator: Translator; terms: readonly GlossaryTerm[]; language: string;
  now: () => number;
  emit: (cues: Cue[]) => void;
  /** Translation stopped by itself; the speech goes on. */
  onHalt: (code: RealtimeErrorCode) => void;
  /** A translation would go over the budget. */
  onBudget: () => void;
  /** From the last sentence of the unit being settled to its translation. */
  onDone?: (unit: Cue) => void;
}

/** Translates settled sentences one unit at a time, in order, and writes each result to its own unit only (design §6). */
export class TranslationQueue {
  readonly #deps: QueueDependencies;
  /** Ids of cues; `asked` ones were asked for by the user and are never left out. */
  #waiting: string[] = [];
  readonly #asked = new Set<string>();
  readonly #running = new Map<string, AbortController>();
  #tokens: number = QUEUE_POLICY.burst;
  #filledAt: number;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #halted: RealtimeErrorCode | null = null;
  #closed = false;
  #idle: (() => void)[] = [];

  constructor(dependencies: QueueDependencies) { this.#deps = dependencies; this.#filledAt = dependencies.now(); }

  get waiting() { return this.#waiting.length; }
  get halted() { return this.#halted; }

  #set(id: string, translation: Partial<Translation> & Pick<Translation, 'state'>): Cue | null {
    return this.#deps.book.translate(id, { text: '', error: null, language: this.#deps.language, ...translation });
  }
  #show(cues: (Cue | null)[]) { const real = cues.filter(cue => cue !== null); if (real.length) this.#deps.emit(real); }

  add(cue: Cue) {
    if (this.#closed) return;
    if (this.#halted) { this.#show([this.#set(cue.id, { state: 'skipped', error: this.#halted })]); return; }
    const changed = [this.#set(cue.id, { state: 'waiting' })];
    this.#waiting.push(cue.id);
    const automatic = this.#waiting.filter(id => !this.#asked.has(id));
    if (automatic.length > QUEUE_POLICY.waiting) {
      this.#waiting = this.#waiting.filter(id => id !== automatic[0]);
      changed.unshift(this.#set(automatic[0], { state: 'skipped' }));
    }
    this.#show(changed);
    this.#pump();
  }

  /** The user asks for these units, which also starts a queue that had stopped. */
  ask(ids: readonly string[]): number {
    this.#halted = null;
    const fresh = ids.filter(id => !this.#waiting.includes(id) && !this.#running.has(id) && this.#deps.book.get(id)?.unit === id);
    for (const id of fresh) this.#asked.add(id);
    this.#show(fresh.map(id => this.#set(id, { state: 'waiting' })));
    this.#waiting.push(...fresh);
    this.#pump();
    return fresh.length;
  }

  #refill() {
    const now = this.#deps.now();
    this.#tokens = Math.min(QUEUE_POLICY.burst, this.#tokens + (now - this.#filledAt) * QUEUE_POLICY.perMinute / 60_000);
    this.#filledAt = now;
  }

  #pump() {
    if (this.#closed || this.#halted) return;
    this.#refill();
    while (this.#running.size < QUEUE_POLICY.parallel && this.#waiting.length) {
      if (this.#tokens < 1) {
        this.#timer ??= setTimeout(() => { this.#timer = null; this.#pump(); }, Math.ceil((1 - this.#tokens) * 60_000 / QUEUE_POLICY.perMinute) + 5);
        return;
      }
      const members = this.#next();
      if (!members.length) continue;
      const [unit] = members;
      const job = {
        text: members.reduce((text, cue) => joinSentences(text, cue.source), ''),
        terms: matchTerms(this.#deps.terms, members.map(cue => cue.source).join('\n')), before: this.#before(unit.id),
      };
      const { input, output } = this.#deps.translator.estimate(job);
      const reservation = this.#deps.ledger.reserve(input, output);
      if (!reservation) {
        this.#show(members.map(cue => this.#set(cue.unit, { state: 'skipped', error: 'budget_reached' })));
        this.#deps.onBudget();
        return;
      }
      this.#tokens--;
      const abort = new AbortController();
      this.#running.set(unit.id, abort);
      void this.#run(unit.id, job, reservation, abort.signal).finally(() => {
        this.#running.delete(unit.id);
        this.#asked.delete(unit.id);
        if (!this.#running.size) for (const resolve of this.#idle.splice(0)) resolve();
        this.#pump();
      });
    }
  }

  /** The next unit; sentences that wait right behind it join when all of it is short. */
  #next(): Cue[] {
    const { book } = this.#deps;
    const first = this.#waiting.shift()!;
    const head = book.get(first);
    if (!head) return [];
    const members = book.members(first);
    if (members.length === 1) {
      const cues = book.all();
      let index = cues.findIndex(cue => cue.id === first), length = head.source.length;
      while (members.length < QUEUE_POLICY.mergeCues) {
        const last = members.at(-1)!, next = cues[++index];
        if (!next || next.epoch !== last.epoch || next.status !== 'final' || next.unit !== next.id || this.#waiting[0] !== next.id) break;
        if (last.endMs === null || next.beginMs - last.endMs > QUEUE_POLICY.mergeGapMs || (length += next.source.length) > QUEUE_POLICY.mergeCharacters) break;
        members.push(next);
        this.#asked.delete(next.id);
        this.#waiting.shift();
      }
      if (members.length > 1) this.#show(book.merge(members.map(cue => cue.id)));
    }
    this.#show([this.#set(first, { state: 'running' })]);
    return members;
  }

  #before(id: string) {
    const done: { source: string; target: string }[] = [];
    for (const cue of this.#deps.book.all()) {
      if (cue.id === id) break;
      if (cue.unit === cue.id && cue.translation?.state === 'done') done.push({ source: this.#deps.book.members(cue.id).reduce((text, member) => joinSentences(text, member.source), ''), target: cue.translation.text });
    }
    return done.slice(-QUEUE_POLICY.context);
  }

  async #run(id: string, job: Parameters<Translator['translate']>[0], reservation: NonNullable<ReturnType<Ledger['reserve']>>, signal: AbortSignal) {
    const { translator, ledger } = this.#deps;
    for (let attempt = 0; ; attempt++) {
      try {
        const { text, usage } = await translator.translate(job, signal);
        ledger.settle(reservation, usage);
        const cue = this.#set(id, { state: 'done', text });
        this.#show([cue]);
        if (cue) this.#deps.onDone?.(cue);
        return;
      } catch (error) {
        const failure = error instanceof TranslationError ? error : new TranslationError('unknown', null, false, { cause: error });
        if (failure.retryable && failure.usage === 'none' && attempt < QUEUE_POLICY.retries && !this.#closed && !this.#halted && !signal.aborted) {
          await new Promise<void>(resolve => {
            const timer = setTimeout(done, QUEUE_POLICY.retryMs * 3 ** attempt * (0.8 + Math.random() * 0.4));
            function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); }
            signal.addEventListener('abort', done);
          });
          if (!signal.aborted && !this.#closed) continue;
        }
        if (failure.usage === 'none') ledger.release(reservation); else ledger.settle(reservation, failure.usage);
        this.#show([this.#set(id, { state: 'failed', error: failure.code })]);
        if (failure.stops) this.halt(failure.code);
        return;
      }
    }
  }

  /** What waits is left out; it can be asked for later. */
  skipWaiting(error: RealtimeErrorCode | null = null) {
    const ids = this.#waiting;
    this.#waiting = [];
    this.#asked.clear();
    if (this.#timer) { clearTimeout(this.#timer); this.#timer = null; }
    this.#show(ids.map(id => this.#set(id, { state: 'skipped', error })));
  }
  halt(code: RealtimeErrorCode) {
    if (this.#halted) return;
    this.#halted = code;
    this.skipWaiting(code);
    this.#deps.onHalt(code);
  }

  /** Waits for what is under way, for a while. */
  async drain(milliseconds: number): Promise<void> {
    if (!this.#running.size) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([new Promise<void>(resolve => this.#idle.push(resolve)), new Promise<void>(resolve => { timer = setTimeout(resolve, milliseconds); })]);
    clearTimeout(timer);
    for (const abort of this.#running.values()) abort.abort();
  }
  close() {
    if (this.#closed) return;
    this.skipWaiting();
    this.#closed = true;
    for (const abort of this.#running.values()) abort.abort();
  }
}
