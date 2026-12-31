import { describe, expect, it, vi } from 'vitest';
import { Ledger } from '../../electron/main/realtime-subtitles/ledger';
import { readMessage, runTask } from '../../electron/main/realtime-subtitles/asr';
import { CueBook, unitsOf } from '../../src/realtime-subtitles/cues';
import { splitLongSentence } from '../../src/realtime-subtitles/segments';
import { exportSubtitles } from '../../src/realtime-subtitles/export';
import { speakerLetter, SpeakerRoster } from '../../src/realtime-subtitles/speakers';
import { speakerEditSchema } from '../../src/realtime-subtitles/contract';
import { sanitizeRealtimePreferences } from '../../src/store/tools/realtime-subtitles/useRealtimeSubtitlesPreferences';

vi.mock('electron', () => ({ BrowserWindow: class {}, ipcMain: {}, session: {} }));

const reply = (speaker_id: unknown, final = true, words: unknown[] = []) => readMessage(JSON.stringify({
  header: { event: 'result-generated', task_id: 't' },
  payload: { output: { sentence: { sentence_id: 1, speaker_id, sentence_end: final, text: '試合開始', words } } },
}), 't')!.results[0];

it('reserves both frames before either can be sent', () => {
  const ledger = new Ledger({ minutes: 1, budget: 0.00003, tokens: 1000 }, 'beijing', 'qwen-mt-flash', null);
  expect(ledger.sendFrame(1, 2)).toBe(false);
  expect(ledger.usage().sentSeconds).toBe(0);
  expect(ledger.sendFrame(1)).toBe(true);
});

describe('speaker turns', () => {
  it('requests the optional capability on fresh installs and keeps an explicit opt-out', () => {
    expect(sanitizeRealtimePreferences({})).toMatchObject({ diarization: true, smartSplit: true });
    expect(sanitizeRealtimePreferences({ diarization: false }).diarization).toBe(false);
    const params = runTask('id', { language: 'ja', sentenceSilence: 500, hotwords: {}, diarization: true }).payload.parameters;
    expect(params).toHaveProperty('speaker_diarization_enabled', true);
    expect(params).not.toHaveProperty('disfluency_removal_enabled');
  });
  it('ignores malformed and interim labels and keeps a real zero', () => {
    expect(reply(0).speakerId).toBe('0');
    expect(reply('spk_02').speakerId).toBe('spk_02');
    for (const id of [-1, null, '', 'unknown', 'null', 'x'.repeat(65), '<img>', {}, true]) expect(reply(id).speakerId).toBeUndefined();
    expect(reply('abc', false).speakerId).toBeUndefined();
    expect(reply(1, true, [{ text: '試合', begin_time: 300, end_time: 800 }]).words).toEqual([{ text: '試合', beginMs: 300, endMs: 800 }]);
    expect(reply(1, true, [{ text: '試合', begin_time: 'abc', end_time: 800 }]).words).toBeUndefined();
  });
  it('reorders a partial whose final timestamp shifts past another speaker', () => {
    const book = new CueBook();
    const result = { epoch: 1, sentence: 1, text: 'いいよ', beginMs: 250, endMs: 950, language: 'ja', final: false };
    book.accept(result);
    book.accept({ ...result, sentence: 2, beginMs: 400, final: true, speaker: { id: 2 } });
    book.accept({ ...result, beginMs: 540, final: true, speaker: { id: 1 } });
    expect(book.all().map(c => c.speaker?.id)).toEqual([2, 1]);
  });
  it('keys numbers by task and rejects markup, new lines and stale IDs at the edit boundary', () => {
    const roster = new SpeakerRoster();
    const a = roster.resolve(1, '0')!;
    roster.rename(a.id, '小林');
    expect(roster.resolve(1, '0')).toEqual({ id: a.id, name: '小林' });
    expect(roster.resolve(2, '0')).toEqual({ id: 2 });
    expect(speakerLetter(27)).toBe('AA');
    for (const name of ['a\nb', '<b>', 'x'.repeat(33), '[A]', '\u202ealias']) {
      expect(speakerEditSchema.safeParse({ sessionId: 's', edit: { action: 'rename', id: 1, name } }).success).toBe(false);
    }
  });
});

describe('long speech', () => {
  const line = '先に行ってください。後から追いかけます。';
  it('uses word boundaries when the returned text matches, and marks estimates otherwise', () => {
    const words = [{ text: '先に行ってください', beginMs: 0, endMs: 3750 }, { text: '後から追いかけます', beginMs: 3900, endMs: 9000 }];
    const parts = splitLongSentence(line, 0, 9000, words);
    expect(parts.map(p => p.source).join('')).toBe(line);
    expect(parts.map(p => p.beginMs)).toEqual([0, 3900]);
    expect(parts.every(p => !p.estimated)).toBe(true);
    expect(splitLongSentence(line, 0, 9000, [{ ...words[0], text: '違う' }, words[1]]).every(p => p.estimated)).toBe(true);
    expect(splitLongSentence('12345678901234567890', 0, 30_000)).toEqual([]);
    expect(splitLongSentence('OK!', 0, 1800)).toEqual([]);
  });
  it('keeps Japanese inflections and counters intact even with kana-sized ASR tokens', () => {
    const text = '誰かにくそ誰かに構わずやるんじゃないかによいしょひどいよ。ひどい痛い後ろから緑川。本作20枚が上限だねコインが。めっちゃ取れるやん。めっちゃ取れる。';
    const words = [...text].map((text, i) => ({ text, beginMs: i * 245, endMs: (i + 1) * 245 }));
    for (const raw of [[], words]) {
      const pieces = splitLongSentence(text, 0, words.length * 245, raw);
      const combined = pieces.map(p => p.source).join('|');
      expect(pieces.length).toBeGreaterThan(1);
      expect(combined.replaceAll('|','')).toBe(text);
      for (const term of ['構わず', '20枚', '取れる']) expect(combined).toContain(term);
      expect(combined).not.toMatch(/構\||わ\|ず|取\|れ|めっ\|ちゃ/);
    }
    expect(splitLongSentence('取り戻せなかった',0,13000)).toEqual([]);
  });
  it('does not fabricate content, duplicate an upstream final or change the end time', () => {
    const book = new CueBook();
    const incoming = { epoch: 2, sentence: 1, text: line, speaker: { id: 1 }, beginMs: 500, endMs: 9650, language: 'ja', final: true };
    const cue = book.accept(incoming)!.cue!;
    const split = book.split(cue)!;
    expect(split.added.map(c => c.id)).toEqual(['2-1', '2-1.1']);
    expect(split.added.every(c => c.estimated)).toBe(true);
    expect(split.added[0].endMs).toBe(split.added[1].beginMs);
    expect(split.added[1].endMs).toBe(9650);
    expect(book.accept(incoming)).toBeNull();
    expect(book.accept({ ...incoming, final: false })).toBeNull();
    expect(exportSubtitles(unitsOf(book.all()), 'source', 'srt').text).toContain('[A] 後から追いかけます。');
  });
});
