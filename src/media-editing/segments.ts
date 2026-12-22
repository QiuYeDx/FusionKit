import { RATE, type Span } from "../audio-editor/timeline";
import { lowerBound } from "./timeline";

/**
 * A video the browser cannot decode is played from short pieces ffmpeg makes of it. They follow the
 * source, not the edit, so a piece that was made once stays right whatever is cut afterwards.
 */
export const SEGMENT = 8 * RATE;

/** The piece that holds the frame at `at`: which one it is, and from which frame to which it goes. */
export function segmentAt(frames: ArrayLike<number>, at: number): Span & { index: number } {
  const last = frames.length - 1;
  const found = lowerBound(frames, at);
  const frame = Math.max(0, Math.min(last - 1, frames[found] === at ? found : found - 1));
  const index = Math.floor(frames[frame] / SEGMENT);
  const start = lowerBound(frames, index * SEGMENT);
  const end = Math.min(last, lowerBound(frames, (index + 1) * SEGMENT));
  return { index, start: frames[start], end: frames[end] };
}
/** The same by number; null if the video has no frame in it. */
export function segment(frames: ArrayLike<number>, index: number): Span | null {
  const last = frames.length - 1;
  const start = lowerBound(frames, index * SEGMENT);
  if (start >= last || frames[start] >= (index + 1) * SEGMENT) return null;
  return { start: frames[start], end: frames[Math.min(last, lowerBound(frames, (index + 1) * SEGMENT))] };
}
