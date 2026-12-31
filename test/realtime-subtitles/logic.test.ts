import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { importSubtitleText } from '../../src/subtitle-studio/formats/import';
import { CueBook, joinSentences, unitsOf, type CueUnit, type SentenceResult } from '../../src/realtime-subtitles/cues';
import { exportName, exportSubtitles } from '../../src/realtime-subtitles/export';
import { addLibraryTerms, hotwordsOf, isHotword, matchTerms, parseGlossary } from '../../src/realtime-subtitles/glossary';
import { sameLanguage } from '../../src/realtime-subtitles/languages';
import { hourlyCost } from '../../src/realtime-subtitles/pricing';
import { Ledger } from '../../electron/main/realtime-subtitles/ledger';

const say = (sentence: number, text: string, more: Partial<SentenceResult> = {}): SentenceResult => ({ epoch: 1, sentence, beginMs: sentence * 1000, endMs: sentence * 1000 + 800, text, final: false, language: null, ...more });

describe('sentences', () => {
  it('replaces interim results in place and takes a final one once', () => {
    const book = new CueBook();
    book.accept(say(1, 'こん'));
    expect(book.accept(say(1, 'こん'))).toBeNull();
    book.accept(say(1, 'こんばんは'));
    expect(book.all()).toMatchObject([{ id: '1-1', source: 'こんばんは', status: 'partial', endMs: null }]);
    expect(book.accept(say(1, 'こんばんは。', { final: true }))?.cue).toMatchObject({ status: 'final', beginMs: 1000, endMs: 1800 });
    expect(book.accept(say(1, 'こんばんは。', { final: true }))).toBeNull();
    expect(book.accept(say(1, 'こん'))).toBeNull();
    expect(book.all()).toHaveLength(1);
  });

  it('keeps the same words said twice, and puts late sentences where they belong', () => {
    const book = new CueBook();
    book.accept(say(2, 'はい。', { final: true }));
    book.accept(say(3, 'はい。', { final: true }));
    book.accept(say(1, 'はい。', { final: true }));
    expect(book.all().map(cue => cue.id)).toEqual(['1-1', '1-2', '1-3']);
  });

  it('never goes back in time when the clock of the service does', () => {
    const book = new CueBook();
    book.accept(say(1, 'a', { final: true, beginMs: 5000, endMs: 6000 }));
    book.accept(say(2, 'b', { final: true, beginMs: 0, endMs: 100 }));
    expect(book.all()[1]).toMatchObject({ beginMs: 5000, endMs: null });
  });

  it('drops empty sentences and ends open ones as interrupted', () => {
    const book = new CueBook();
    book.accept(say(1, '  ', { final: true }));
    book.accept(say(2, 'え'));
    expect(book.accept(say(2, '', { final: true }))).toEqual({ cue: null, removed: ['1-2'] });
    book.accept(say(3, 'なに'));
    expect(book.endEpoch(1)).toMatchObject([{ id: '1-3', status: 'interrupted' }]);
    expect(book.accept(say(3, 'なに？', { final: true }))).toBeNull();
    expect(book.translate('1-3', { state: 'done', text: 'x', language: 'zh-Hans', error: null })).toBeNull();
  });

  it('shows merged sentences as one unit and trims whole units', () => {
    const book = new CueBook(3);
    for (const [number, text] of [[1, 'はい。'], [2, 'そう。'], [3, 'OK.']] as const) book.accept(say(number, text, { final: true }));
    book.merge(['1-1', '1-2']);
    book.translate('1-1', { state: 'done', text: '是的，没错。', language: 'zh-Hans', error: null });
    expect(unitsOf(book.all())).toMatchObject([{ id: '1-1', members: ['1-1', '1-2'], source: 'はい。そう。', beginMs: 1000, endMs: 2800, translation: { text: '是的，没错。' } }, { id: '1-3' }]);
    expect(book.accept(say(4, 'next', { final: true }))!.removed).toEqual(['1-1', '1-2']);
    expect(book.trimmed).toBe(2);
    expect(joinSentences('One.', 'Two.')).toBe('One. Two.');
  });

  it('keeps what is being said when the list is cleared', () => {
    const book = new CueBook();
    book.accept(say(1, 'done', { final: true }));
    book.accept(say(2, 'talking'));
    expect(book.clear()).toEqual(['1-1']);
    expect(book.accept(say(1, 'done', { final: true }))).toBeNull();
    expect(book.accept(say(2, 'talking.', { final: true }))!.cue).toMatchObject({ status: 'final' });
  });
});

describe('glossary', () => {
  it('reads pairs and words, and reports what the service would refuse', () => {
    const { terms, issues } = parseGlossary('# 名字\nぺこら=佩克拉\nすいせい ＝ 彗星\nホロウナイト\n兎田ぺこらのとても長い名前のひと\nぺこら=佩可拉\n');
    expect(terms).toEqual([{ source: 'ぺこら', target: '佩克拉' }, { source: 'すいせい', target: '彗星' }, { source: 'ホロウナイト', target: null }, { source: '兎田ぺこらのとても長い名前のひと', target: null }]);
    expect(issues).toEqual([{ line: 5, code: 'too_long', text: '兎田ぺこらのとても長い名前のひと' }, { line: 6, code: 'conflict', text: 'ぺこら' }]);
    expect(hotwordsOf(terms)).toEqual({ ぺこら: 4, すいせい: 4, ホロウナイト: 4 });
    expect(matchTerms(terms, 'ぺこらとホロウナイト')).toEqual([{ source: 'ぺこら', target: '佩克拉' }]);
  });
  it('counts the way the service does', () => {
    expect(isHotword('Фенибут Белфарм')).toBe(true);
    expect(isHotword('Клофелин Белмедпрепараты')).toBe(false);
    expect(isHotword('Human immunodeficiency virus type 1')).toBe(true);
    expect(isHotword('a b c d e f g h')).toBe(false);
  });
});

describe('export', () => {
  const unit = (id: string, beginMs: number, endMs: number | null, source: string, text?: string, status: CueUnit['status'] = 'final'): CueUnit =>
    ({ id, members: [id], beginMs, endMs, source, status, translation: text ? { state: 'done', text, language: 'zh-Hans', error: null } : null });
  const units = [unit('1', 0, 1500, 'はい。', '是。'), unit('2', 3_661_002, null, 'a < b & c', undefined), unit('3', 3_661_902, 3_661_800, '途中', undefined, 'interrupted'), unit('4', 3_700_000, null, 'まだ', undefined, 'partial')];
  it('writes what is there and makes up neither translations nor order', () => {
    const both = exportSubtitles(units, 'bilingual', 'srt');
    expect(both).toMatchObject({ cues: 3, missing: 2 });
    expect(both.text).toBe('1\n00:00:00,000 --> 00:00:01,500\nはい。\n是。\n\n2\n01:01:01,002 --> 01:01:01,902\na < b & c\n\n3\n01:01:01,902 --> 01:01:01,903\n途中\n');
    expect(exportSubtitles(units, 'target', 'srt')).toMatchObject({ cues: 1, missing: 2 });
    expect(exportSubtitles(units, 'source', 'srt')).toMatchObject({ cues: 3, missing: 0 });
    expect(exportSubtitles([], 'source', 'vtt').cues).toBe(0);
  });
  it('is read back by Subtitle Studio with the same sentences', () => {
    for (const format of ['srt', 'vtt'] as const) {
      const { text } = exportSubtitles(units, 'source', format);
      const { cues } = importSubtitleText(text, { format, displayName: `a.${format}`, encoding: 'utf-8', digest: createHash('sha256').update(text).digest('hex') }, randomUUID);
      expect(cues.map(cue => [cue.timing.startMs, cue.source.plain])).toEqual([[0, 'はい。'], [3_661_002, 'a < b & c'], [3_661_902, '途中']]);
    }
  });
  it('names the file for every system', () => {
    expect(exportName('实时字幕: a/b', new Date(2026, 11, 30, 9, 5).getTime())).toBe('实时字幕 a b 2026-12-30 09.05');
  });
  it('copies terms of the materials once', () => {
    const terms = [{ source: 'ぺこら', target: '佩克拉', aliases: ['ぺこーら', 'ぺこら'], strength: 'required' }, { source: 'HP', target: 'x', aliases: [], strength: 'keep_source' }, { source: 'a=b', target: 'c', aliases: [], strength: 'preferred' }];
    const first = addLibraryTerms('すいせい=彗星\n', terms);
    expect(first).toEqual({ text: 'すいせい=彗星\nぺこら=佩克拉\nぺこーら=佩克拉\nHP=HP', added: 3 });
    expect(addLibraryTerms(first.text, terms).added).toBe(0);
  });
});

describe('money', () => {
  const limits = { minutes: 120, budget: 1, tokens: 1000 };
  it('bills a finished task by its last count and keeps the rest of a lost one as unknown', () => {
    const ledger = new Ledger(limits, 'beijing', 'qwen-mt-flash', null);
    for (let i = 0; i < 100; i++) expect(ledger.sendFrame(1)).toBe(true);
    ledger.billed(1, 6);
    ledger.billed(1, 4);
    expect(ledger.usage()).toMatchObject({ sentSeconds: 10, billedSeconds: 6 });
    expect(ledger.usage().cost.confirmed).toBeCloseTo(0.0015, 8);
    expect(ledger.usage().cost.pending).toBeCloseTo(0.001, 8);
    ledger.endSpeech(1, true);
    expect(ledger.usage().cost).toMatchObject({ pending: 0, unknown: 0 });
    for (let i = 0; i < 20; i++) ledger.sendFrame(2);
    ledger.endSpeech(2, false);
    expect(ledger.usage().cost.unknown).toBeCloseTo(0.0005, 8);
  });
  it('sends nothing that would go over the budget, counting what is reserved and unknown', () => {
    const ledger = new Ledger({ ...limits, budget: 0.001 }, 'beijing', 'qwen-mt-flash', null);
    const first = ledger.reserve(100, 400)!;
    expect(first).not.toBeNull();
    expect(ledger.reserve(100, 400)).toBeNull();
    ledger.settle(first, null);
    expect(ledger.reserve(100, 400)).toBeNull();
    expect(ledger.usage().unknownRequests).toBe(1);
    ledger.limits = { ...limits, budget: 0.002 };
    const second = ledger.reserve(100, 400)!;
    ledger.settle(second, { input: 70, output: 10 });
    expect(ledger.usage()).toMatchObject({ inputTokens: 70, outputTokens: 10, requests: 2 });
    let frames = 0;
    while (ledger.sendFrame(1)) frames++;
    expect(ledger.budgetReached).toBe(true);
    expect(frames).toBeGreaterThan(20);
    expect(frames).toBeLessThan(80);
  });
  it('limits the task model by tokens and shows its price apart', () => {
    const ledger = new Ledger(limits, 'beijing', 'task-model', { input: 1, output: 2 });
    const reservation = ledger.reserve(100, 800)!;
    expect(ledger.reserve(100, 800)).toBeNull();
    ledger.settle(reservation, { input: 100, output: 50 });
    expect(ledger.usage().taskModelCost).toBeCloseTo(0.0002, 8);
    expect(ledger.usage().cost).toEqual({ confirmed: 0, pending: 0, unknown: 0 });
    expect(new Ledger(limits, 'beijing', 'task-model', { input: 0, output: 0 }).usage().taskModelCost).toBeNull();
  });
  it('estimates an hour', () => {
    expect(hourlyCost('beijing', null)).toBeCloseTo(0.9, 6);
    expect(hourlyCost('beijing', 'qwen-mt-flash')).toBeCloseTo(0.9915, 4);
    expect(sameLanguage('zh', 'zh-Hans')).toBe(true);
    expect(sameLanguage('auto', 'zh-Hans')).toBe(false);
  });
});
