import { splitLongSentence, type TimedWord } from './segments';
import type { Attribution, Speaker } from './speakers';
import type { RealtimeErrorCode } from './contract';

/** Display only. Never used as translation history, copied text or export content. */
export interface DraftTranslation { source: string; text: string }

/** A partial result may acquire punctuation as speech continues. */
export const speechContent = (text: string) => text.replace(/[\s\p{P}]/gu, '');

/** One sentence as the speech service numbers it. Its id says which task and which sentence it is; the text never does. */
export interface Cue extends Attribution {
  id: string;
  /** Counts the recognition tasks of a session: each reconnection, pause and quiet stretch begins a new one. */
  epoch: number;
  sentence: number;
  /** A long final is split before translation. Part 0 inherits the partial's ID. */
  part?: number;
  estimated?: boolean;
  /** Time in this session, ms. */
  beginMs: number;
  /** Null while the sentence is being said, or when the service gave no usable end. */
  endMs: number | null;
  source: string;
  /** `interrupted`: the connection ended before the service settled the sentence. */
  status: 'partial' | 'final' | 'interrupted';
  /** What the service heard, when it says so. */
  language: string | null;
  /** The cue whose translation covers this one; its own id unless short sentences were translated together. */
  unit: string;
  draft?: DraftTranslation;
  /** Only on the first cue of a unit; null while nobody asked for one. */
  translation: Translation | null;
}
export interface Translation {
  state: 'waiting' | 'running' | 'done' | 'failed' | 'skipped';
  text: string;
  language: string;
  error: RealtimeErrorCode | null;
}

/** What the page and the subtitle window show as one: a sentence, or short ones that were translated together. */
export interface CueUnit extends Attribution {
  id: string; members: string[]; beginMs: number; endMs: number | null; source: string;
  estimated?: boolean;
  status: Cue['status']; draft?: DraftTranslation; translation: Translation | null;
}
const WIDE = /[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]$/;
/** Japanese and Chinese sentences follow each other without a space. */
export const joinSentences = (a: string, b: string): string => !a ? b : a + (WIDE.test(a) ? '' : ' ') + b;

export function unitsOf(cues: Iterable<Cue>): CueUnit[] {
  const units = new Map<string, CueUnit>();
  for (const cue of cues) {
    const unit = units.get(cue.unit);
    if (!unit) units.set(cue.unit, { id: cue.unit, members: [cue.id], estimated: cue.estimated, speaker: cue.speaker, channel: cue.channel, beginMs: cue.beginMs, endMs: cue.endMs, source: cue.source, status: cue.status, draft: cue.draft, translation: cue.translation });
    else {
      unit.members.push(cue.id);
      unit.source = joinSentences(unit.source, cue.source);
      unit.endMs = cue.endMs;
    }
  }
  return [...units.values()];
}

/** A result of the speech service, with its times already in session time. */
export interface SentenceResult extends Attribution { epoch: number; sentence: number; beginMs: number | null; endMs: number | null; text: string; final: boolean; language: string | null }

export function compareCues(a: Cue, b: Cue) {
  return a.beginMs - b.beginMs || a.epoch - b.epoch || a.sentence - b.sentence || (a.part ?? 0) - (b.part ?? 0);
}

export const MAX_CUES = 5000;

/**
 * The session's sentences (design §5). An interim result replaces the one before it, a final result is
 * taken once, and nothing that comes later for that sentence changes it.
 */
export class CueBook {
  readonly #cues = new Map<string, Cue>();
  readonly #limit: number;
  /** A sentence the service settled; also when it had no words. */
  readonly #settled = new Set<string>();
  readonly #ended = new Set<number>();
  trimmed = 0;

  constructor(limit = MAX_CUES) { this.#limit = limit; }

  get size() { return this.#cues.size; }
  get(id: string) { return this.#cues.get(id); }
  all(): Cue[] { return [...this.#cues.values()]; }
  members(unit: string): Cue[] { return this.all().filter(cue => cue.unit === unit); }

  /** Null: the result changes nothing. `removed` are the ids that went. */
  accept(result: SentenceResult): { cue: Cue | null; removed: string[] } | null {
    const { epoch, sentence, final } = result;
    const id = `${epoch}-${sentence}`;
    if (sentence < 1 || this.#ended.has(epoch) || this.#settled.has(id)) return null;
    const known = this.#cues.get(id);
    const text = result.text.trim();
    if (!text) {
      // Settled without words, or a preview that was taken back.
      if (final) this.#settled.add(id);
      if (!known) return null;
      this.#cues.delete(id);
      return { cue: null, removed: [id] };
    }
    if (final) this.#settled.add(id);
    const last = this.#before(epoch, sentence, result.channel);
    const beginMs = Math.max(last?.beginMs ?? 0, result.beginMs ?? known?.beginMs ?? last?.endMs ?? 0);
    const cue: Cue = {
      id, epoch, sentence, speaker: result.speaker, channel: result.channel, beginMs, endMs: final && result.endMs !== null && result.endMs >= beginMs ? result.endMs : null, source: text, status: final ? 'final' : 'partial',
      language: result.language ?? known?.language ?? null, unit: id, translation: null,
    };
    if (known && !final && known.source === cue.source && known.beginMs === cue.beginMs && known.language === cue.language) return null;
    if (known?.draft && speechContent(text).startsWith(speechContent(known.draft.source))) cue.draft = known.draft;
    this.#cues.set(id, cue);
    if (known ? known.beginMs !== cue.beginMs : cue.channel || this.all().at(-2) !== last) this.#sort();
    return { cue, removed: this.#trim() };
  }

  /** Keep the upstream sentence settled as one, including for duplicate and out-of-order packets. */
  split(cue: Cue, words?: TimedWord[]) {
    if (cue.status !== 'final' || cue.endMs === null || cue.part !== undefined || this.get(cue.id) !== cue) return null;
    const parts = splitLongSentence(cue.source, cue.beginMs, cue.endMs, words);
    if (!parts.length) return null;
    const added = parts.map((segment, part) => {
      const id = part ? `${cue.id}.${part}` : cue.id;
      const next = { ...cue, ...segment, id, unit: id, part, draft: undefined };
      this.#cues.set(id, next);
      return next;
    });
    this.#sort();
    return { added, removed: this.#trim() };
  }

  /** The sentence before this one; packets may come in another order than the sentences. */
  #before(epoch: number, sentence: number, channel: Cue['channel']): Cue | undefined {
    const earlier = (cue: Cue) => cue.epoch < epoch || cue.epoch === epoch && cue.sentence < sentence;
    let last: Cue | undefined;
    for (const cue of this.#cues.values()) if (channel === cue.channel && !cue.part && earlier(cue)) last = cue;
    return last;
  }
  #sort() {
    const cues = this.all().sort(compareCues);
    this.#cues.clear();
    for (const cue of cues) this.#cues.set(cue.id, cue);
  }
  #trim(): string[] {
    const removed: string[] = [];
    while (this.#cues.size > this.#limit) {
      // A whole unit goes, so that no sentence is left without its translation.
      const unit = this.#cues.values().next().value!.unit;
      for (const cue of this.members(unit)) { this.#cues.delete(cue.id); removed.push(cue.id); this.trimmed++; }
    }
    return removed;
  }

  /** A task ended: what it had not settled stays readable, marked as cut off. */
  endEpoch(epoch: number): Cue[] {
    const changed: Cue[] = [];
    for (const cue of this.#cues.values()) if (cue.epoch === epoch && cue.status === 'partial') {
      const next: Cue = { ...cue, status: 'interrupted', draft: undefined };
      this.#cues.set(cue.id, next);
      changed.push(next);
    }
    this.#ended.add(epoch);
    return changed;
  }

  /** Puts sentences under one translation; the first of them carries it. */
  merge(ids: readonly string[]): Cue[] {
    const [head] = ids;
    return ids.flatMap(id => {
      const cue = this.#cues.get(id);
      if (!cue) return [];
      const next: Cue = { ...cue, unit: head, draft: undefined, translation: id === head ? cue.translation : null };
      this.#cues.set(id, next);
      return [next];
    });
  }

  /** Identity edits affect all members of a unit, never a still-changing partial. */
  attribute(matches: (cue: Cue) => boolean, speaker?: Speaker): Cue[] {
    const changed: Cue[] = [];
    for (const cue of this.#cues.values()) {
      if (cue.status === 'partial' || !matches(cue)) continue;
      const next = { ...cue, speaker };
      this.#cues.set(cue.id, next);
      changed.push(next);
    }
    return changed;
  }

  setDraft(id: string, draft?: DraftTranslation): Cue | null {
    const cue = this.#cues.get(id);
    if (!cue || (draft ? cue.status !== 'partial' || !speechContent(cue.source).startsWith(speechContent(draft.source)) : !cue.draft)) return null;
    const next = { ...cue, draft };
    this.#cues.set(id, next);
    return next;
  }

  translate(unit: string, translation: Translation | null): Cue | null {
    const cue = this.#cues.get(unit);
    if (!cue || cue.status !== 'final' || cue.unit !== unit) return null;
    const pending = translation?.state === 'waiting' || translation?.state === 'running';
    const next: Cue = { ...cue, translation, draft: pending ? cue.draft : undefined };
    this.#cues.set(unit, next);
    return next;
  }

  clear(): string[] {
    const ids = [...this.#cues.keys()];
    // A sentence that is being said goes on; it belongs to what comes next.
    const open = this.all().filter(cue => cue.status === 'partial');
    this.#cues.clear();
    for (const cue of open) this.#cues.set(cue.id, cue);
    this.trimmed = 0;
    return ids.filter(id => !this.#cues.has(id));
  }
}
