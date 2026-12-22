import type { Source } from "@/audio-editor/contract";
import type { Role } from "@/audio-recorder/contract";

let owner = "";
const blocks = new Map<string, Promise<number[]>>();
const ready = new Map<string, number[]>();
const keyOf = (block: number, role?: Role) => (role ?? "") + block;

/** The peaks of the open track, read once for the waveform and the search for pauses alike. */
export function readPeaks({ id, track }: Source, block: number, role?: Role): Promise<number[]> {
  const source = id + ":" + track;
  if (owner !== source) { owner = source; blocks.clear(); ready.clear(); }
  const key = keyOf(block, role);
  let peaks = blocks.get(key);
  if (!peaks) {
    peaks = window.audioEditor!.peaks({ id, track, block, role });
    blocks.set(key, peaks);
    peaks.then(value => { if (blocks.get(key) === peaks) ready.set(key, value); }, () => { if (blocks.get(key) === peaks) blocks.delete(key); });
  }
  return peaks;
}

/** What has been read already, without waiting. */
export const knownPeaks = (block: number, role?: Role) => ready.get(keyOf(block, role));
