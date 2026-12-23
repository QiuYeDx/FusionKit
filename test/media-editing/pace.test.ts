import { describe, expect, it } from 'vitest';
import { RATE } from '../../src/audio-editor/timeline';
import { PLAIN, lookSchema, savedFrames, validLook } from '../../src/media-editing/look';
import { paceOf, savedAt, savedLength, setPace, speedAt, stretches, type Tempo } from '../../src/media-editing/pace';
import { mappedFiles } from '../../src/media-editing/timeline';

const s = (start: number, end: number) => ({ start: start * RATE, end: end * RATE });
const whole = [s(0, 20)];

describe('parts of a video with a speed of their own', () => {
  it('sets, reads, overrides and removes them on the source, through cuts', () => {
    let tempo: Tempo = { speed: 100, paces: [] };
    tempo = setPace(tempo, whole, s(4, 8), 200)!;
    expect(paceOf(tempo, whole, s(5, 6))).toBe(200);
    expect(paceOf(tempo, whole, s(3, 6))).toBeUndefined();
    expect(paceOf(tempo, whole, s(9, 10))).toBeNull();
    tempo = setPace(tempo, whole, s(6, 10), 400)!;
    expect(tempo.paces).toEqual([{ ...s(4, 6), speed: 200 }, { ...s(6, 10), speed: 400 }]);
    expect([3, 4, 6, 10].map(at => speedAt(tempo, at * RATE))).toEqual([100, 200, 400, 100]);
    expect(setPace(tempo, whole, s(5, 7), null)!.paces).toEqual([{ ...s(4, 5), speed: 200 }, { ...s(7, 10), speed: 400 }]);
    // 10 to 12 is cut out; the selection reaches over it and stays one stretch.
    const parts = [s(0, 10), s(12, 20)];
    expect(setPace({ speed: 100, paces: [] }, parts, s(9, 12), 50)!.paces).toEqual([{ ...s(9, 14), speed: 50 }]);
    expect(setPace(tempo, whole, s(3, 3), 200)).toBeNull();
    let many: Tempo | null = { speed: 100, paces: [] };
    for (let i = 0; i < 64; i++) many = setPace(many!, [s(0, 200)], s(i * 2, i * 2 + 1), 200);
    expect(many!.paces).toHaveLength(64);
    expect(setPace(many!, [s(0, 200)], s(150, 151), 200)).toBeNull();
  });

  it('puts frames, captions and lengths where the saved video has them', () => {
    const tempo = { speed: 200, paces: [{ ...s(4, 6), speed: 50 }, { ...s(6, 10), speed: 400 }] };
    const parts = [s(0, 5), s(6, 20)];
    // 4 s at 2×, 1 s at 0.5×, 4 s at 4×, 10 s at 2×.
    expect(stretches(parts, tempo).map(({ speed, saved }) => [speed, saved / RATE])).toEqual([[200, 2], [50, 2], [400, 1], [200, 5]]);
    expect(savedLength(parts, tempo)).toBe(10 * RATE);
    expect([0, 2, 4.5, 5, 7, 19].map(at => savedAt(stretches(parts, tempo), at * RATE) / RATE)).toEqual([0, 1, 3, 4, 4.5, 10]);
    const frames = Array.from({ length: 501 }, (_, i) => i * RATE / 25);
    const { times, total } = savedFrames(frames, parts, tempo);
    expect(total).toBe(10 * RATE);
    expect(times.every((time, i) => !i || time - times[i - 1] >= RATE / 75)).toBe(true);
    expect(times.filter(time => time >= 2 * RATE && time < 4 * RATE)).toHaveLength(25);
    const files = mappedFiles({ name: 'a.srt', cues: [{ ...s(4, 5), text: '慢' }, { ...s(6, 8), text: '快' }] }, parts, tempo);
    expect(files.srt).toContain('00:00:02,000 --> 00:00:04,000\n慢');
    expect(files.srt).toContain('00:00:04,000 --> 00:00:04,500\n快');
    expect(JSON.parse(files.mapping).speeds).toHaveLength(4);
  });

  it('reads drafts from before and refuses stretches outside the video', () => {
    const { paces: _, ...old } = PLAIN;
    expect(lookSchema.parse(old)).toEqual(PLAIN);
    const picture = { width: 640, height: 360, aspect: 1 };
    expect(validLook({ ...PLAIN, paces: [{ ...s(1, 2), speed: 200 }] }, picture, 2 * RATE)).toBe(true);
    expect(validLook({ ...PLAIN, paces: [{ ...s(1, 3), speed: 200 }] }, picture, 2 * RATE)).toBe(false);
    expect(validLook({ ...PLAIN, paces: [{ ...s(1, 3), speed: 200 }, { ...s(2, 4), speed: 50 }] }, picture, 9 * RATE)).toBe(false);
  });
});
