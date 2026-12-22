import { useEffect, useState } from "react";
import type { Measured, Source } from "@/audio-editor/contract";
import type { Edit } from "@/audio-editor/timeline";
import { roles, type Role } from "@/audio-recorder/contract";

/** A track and who reads it: the audio editor unless the video trimmer says otherwise. */
export type Reader = Source & { peaks?: (request: Source & { block: number; role?: Role }) => Promise<Measured> };

let owner = "";
const blocks = new Map<string, Promise<Measured>>();
const ready = new Map<string, Measured>();
const keyOf = (block: number, role?: Role) => (role ?? "") + block;

/** What a block of the open track holds, read once for the waveform, the search for pauses and the loudness alike. */
export function readBlock({ id, track, peaks }: Reader, block: number, role?: Role): Promise<Measured> {
  const source = id + ":" + track;
  if (owner !== source) { owner = source; blocks.clear(); ready.clear(); }
  const key = keyOf(block, role);
  const known = blocks.get(key);
  if (known) return known;
  const request = { id, track, block, role };
  const reading = peaks ? peaks(request) : window.audioEditor!.peaks(request);
  blocks.set(key, reading);
  reading.then(value => { if (blocks.get(key) === reading) ready.set(key, value); }, () => { if (blocks.get(key) === reading) blocks.delete(key); });
  return reading;
}

/** What has been read already, without waiting. */
export const knownPeaks = (block: number, role?: Role) => ready.get(keyOf(block, role))?.peaks;
export const knownPower = (block: number, role?: Role) => ready.get(keyOf(block, role))?.power;

/** Reads every block an edit uses while `wanted`, and says how far it is. */
export function useBlocks({ id, track, peaks }: Reader, needed: number[], stems: Edit["stems"], wanted: boolean, halted: boolean) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [, setRead] = useState(0);
  const double = !!stems;
  const loaded = !wanted || owner !== id + ":" + track ? 0
    : needed.filter(block => (double ? roles : [undefined]).every(role => ready.has(keyOf(block, role)))).length;
  useEffect(() => {
    if (!wanted || halted) return;
    let live = true;
    setFailed(false);
    void (async () => {
      for (const block of needed) for (const role of double ? roles : [undefined]) {
        if (!live) return;
        if (owner === id + ":" + track && ready.has(keyOf(block, role))) continue;
        await readBlock({ id, track, peaks }, block, role);
        if (live) setRead(n => n + 1);
      }
    })().catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [id, track, peaks, needed, double, wanted, halted, attempt]);
  return { loaded, count: needed.length, ready: wanted && loaded === needed.length, failed, retry: () => setAttempt(n => n + 1) };
}
