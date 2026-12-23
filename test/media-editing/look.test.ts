import { describe, expect, it } from 'vitest';
import { cropOf, isPlain, lookSchema, outputSize, partOf, PLAIN, pull, savedFrames, shaped, shapeOf, turned, unturned, validLook, WHOLE, type Handle } from '../../src/media-editing/look';
import { mappedFiles, planCuts } from '../../src/media-editing/timeline';
import { initialEdit, RATE } from '../../src/audio-editor/timeline';

const wide = { width: 1920, height: 1080, aspect: 1 };
const least = { width: 0.1, height: 0.1 };

describe('crop and turn', () => {
  it('goes to the turned picture and back', () => {
    const rect = { x: 0.1, y: 0.2, width: 0.3, height: 0.5 };
    for (const rotate of [0, 90, 180, 270] as const) for (const flip of [false, true]) {
      const back = unturned(turned(rect, { rotate, flip }), { rotate, flip });
      for (const key of ['x', 'y', 'width', 'height'] as const) expect(back[key]).toBeCloseTo(rect[key], 10);
    }
    // The top left corner of a picture turned clockwise is at the top right.
    const corner = turned({ x: 0, y: 0, width: 0.2, height: 0.1 }, { rotate: 90, flip: false });
    expect([corner.x, corner.y, corner.width, corner.height]).toEqual([0.9, 0, 0.1, 0.2]);
    expect(shapeOf(wide, { rotate: 90 })).toBeCloseTo(9 / 16);
  });
  it('keeps even pixels inside the picture and calls the whole picture no crop', () => {
    expect(cropOf(WHOLE, { ...wide, width: 1919 })).toBeNull();
    const crop = cropOf({ x: 0.7013, y: 0.333, width: 0.2987, height: 0.6671 }, { width: 1279, height: 719, aspect: 1 })!;
    expect(validLook({ ...PLAIN, crop }, { width: 1279, height: 719, aspect: 1 })).toBe(true);
    expect(cropOf({ x: 0.99, y: 0.99, width: 0.001, height: 0.001 }, wide)).toEqual({ x: 1856, y: 1016, width: 64, height: 64 });
    expect(validLook({ ...PLAIN, crop: { x: 1, y: 0, width: 100, height: 100 } }, wide)).toBe(false);
    expect(validLook({ ...PLAIN, crop: { x: 1900, y: 0, width: 100, height: 100 } }, wide)).toBe(false);
    expect(partOf({ x: 960, y: 0, width: 960, height: 1080 }, wide)).toEqual({ x: 0.5, y: 0, width: 0.5, height: 1 });
  });
  it('pulls handles within the picture, keeping the shape when asked', () => {
    const rect = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
    expect(pull(rect, 'se', { x: 2, y: 0.5 }, null, least)).toEqual({ x: 0.25, y: 0.25, width: 0.75, height: 0.25 });
    expect(pull(rect, 'w', { x: 0.9, y: 0 }, null, least)).toMatchObject({ x: 0.65, width: 0.1, y: 0.25, height: 0.5 });
    for (const handle of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as Handle[]) for (const to of [{ x: -1, y: -1 }, { x: 0.4, y: 0.7 }, { x: 2, y: 2 }]) for (const ratio of [0.4, 1, 2.2]) {
      const next = pull(shaped(rect, ratio), handle, to, ratio, least);
      expect(next.width / next.height).toBeCloseTo(ratio, 8);
      expect(Math.min(next.x, next.y)).toBeGreaterThanOrEqual(-1e-9);
      expect(Math.max(next.x + next.width, next.y + next.height)).toBeLessThanOrEqual(1 + 1e-9);
    }
  });
  it('gives the size of the saved picture', () => {
    expect(outputSize(PLAIN, { width: 1279, height: 719, aspect: 1 })).toEqual({ width: 1280, height: 720 });
    expect(outputSize({ ...PLAIN, rotate: 90 }, wide, 720)).toEqual({ width: 720, height: 1280 });
    expect(outputSize({ ...PLAIN, crop: { x: 0, y: 0, width: 606, height: 1080 } }, wide, 2160)).toEqual({ width: 606, height: 1080 });
  });
});

describe('speed', () => {
  const frames = Array.from({ length: 601 }, (_, i) => i * 800);
  it('knows the time of every frame it keeps', () => {
    const parts = [{ start: 0, end: 48000 }, { start: 96000, end: 144000 }];
    expect(savedFrames(frames, parts, 100)).toEqual({ times: Array.from({ length: 120 }, (_, i) => i * 800), total: 96000 });
    const twice = savedFrames(frames, parts, 200);
    expect([twice.times.length, twice.times[1], twice.total]).toEqual([60, 800, 48000]);
    expect(savedFrames(frames, parts, 50).times).toHaveLength(120);
    // 30 frames a second are not thinned out at double speed.
    expect(savedFrames(frames.filter((_, i) => i % 2 === 0), parts, 200).times).toHaveLength(60);
  });
  it('scales captions and says so in the map', () => {
    const captions = { name: 'a.srt', cues: [{ start: 2 * RATE, end: 4 * RATE, text: '一' }] };
    const files = mappedFiles(captions, [{ start: 0, end: 8 * RATE }], { speed: 200, paces: [] });
    expect(files.srt).toContain('00:00:01,000 --> 00:00:02,000');
    const map = JSON.parse(files.mapping);
    expect([map.speed, map.clips[0].end, map.cues[0].output.end]).toEqual([2, 4 * RATE, 2 * RATE]);
    expect(JSON.parse(mappedFiles(captions, [{ start: 0, end: 8 * RATE }]).mapping).speed).toBeUndefined();
  });
  it('rejects a look it cannot make', () => {
    expect(isPlain(lookSchema.parse(PLAIN))).toBe(true);
    for (const bad of [{ speed: 5 }, { rotate: 45 }, { volume: 300 }, { filter: 'x' }]) expect(lookSchema.safeParse({ ...PLAIN, ...bad }).success).toBe(false);
  });
});

describe('plans of many clips', () => {
  const parts = Array.from({ length: 300 }, (_, i) => ({ start: i * 4800, end: i * 4800 + 2400 }));
  const edit = { ...initialEdit(300 * 4800), parts };
  it('joins any number, but limits the files', () => {
    expect(planCuts(edit, 'all', 'exact', [0], 1440000)[0].parts).toHaveLength(300);
    expect(planCuts(edit, 'split', 'exact', [0], 1440000)).toEqual([]);
    const glued = { ...edit, glue: parts.filter((_, i) => i % 100).map(p => p.start) };
    const files = planCuts(glued, 'split', 'exact', [0], 1440000);
    expect(files.map(file => file.parts.length)).toEqual([100, 100, 100]);
    // A copy cannot leave out the pauses inside a clip.
    expect(planCuts(glued, 'split', 'copy', [0], 1440000)).toEqual([]);
  });
});
