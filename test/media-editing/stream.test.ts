import { describe, expect, it } from 'vitest';
import { byteRange } from '../../electron/main/media-editing/stream';
import { segment, segmentAt, SEGMENT } from '../../src/media-editing/segments';
import { RATE } from '../../src/audio-editor/timeline';

describe('reading a video for the player', () => {
  it.each([
    [null, { start: 0, end: 99, partial: false }],
    ['bytes=0-', { start: 0, end: 99, partial: true }],
    ['bytes=10-19', { start: 10, end: 19, partial: true }],
    ['bytes=90-500', { start: 90, end: 99, partial: true }],
    ['bytes=-5', { start: 95, end: 99, partial: true }],
    ['bytes=100-', null], ['bytes=20-10', null], ['bytes=-', null], ['bytes=1-2,4-5', null], ['items=0-1', null],
  ])('answers the range %s', (header, expected) => { expect(byteRange(header, 100)).toEqual(expected); });

  it('divides the source into pieces that meet on frames and leave none out', () => {
    // Three pictures a second, then a hole of twenty seconds, then 25 a second.
    const frames = [...Array.from({ length: 30 }, (_, i) => i * RATE / 3), ...Array.from({ length: 251 }, (_, i) => 30 * RATE + i * RATE / 25)];
    const pieces: { start: number; end: number }[] = [];
    for (let i = 0; i < 6; i++) { const piece = segment(frames, i); if (piece) pieces.push(piece); }
    expect(segment(frames, 2)).toBeNull();
    expect(segment(frames, 9)).toBeNull();
    expect(pieces[0].start).toBe(0);
    expect(pieces.at(-1)!.end).toBe(frames.at(-1));
    pieces.slice(1).forEach((piece, i) => expect(piece.start).toBe(pieces[i].end));
    for (const frame of frames.slice(0, -1)) {
      const { index, start, end } = segmentAt(frames, frame);
      expect(segment(frames, index)).toEqual({ start, end });
      expect(frame >= start && frame < end).toBe(true);
    }
    // Between two pictures the earlier one is on the screen.
    expect(segmentAt(frames, 15 * RATE).index).toBe(segmentAt(frames, frames[29]).index);
    expect(segmentAt(frames, frames.at(-1)!).end).toBe(frames.at(-1));
    expect(SEGMENT % RATE).toBe(0);
  });
});
