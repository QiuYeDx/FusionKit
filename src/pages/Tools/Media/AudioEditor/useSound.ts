import { useEffect, useMemo, useState } from "react";
import type { Source } from "@/audio-editor/contract";
import { findNoise, levelCurve, timelinePower } from "@/audio-editor/loudness";
import { blocksOf } from "@/audio-editor/pauses";
import { type Edit } from "@/audio-editor/timeline";
import { knownPower, useBlocks } from "./peaks";

const START = { strength: "medium" } as const;

/** What noise reduction and leveling need to know of the sound, measured once either is asked for. */
export function useSound(source: Source, edit: Edit, commit: (edit: Edit) => void, halted: boolean) {
  /** Noise reduction was switched on and is waiting for a sample to be found. */
  const [seeking, setSeeking] = useState(false);
  const [missing, setMissing] = useState(false);
  const { parts, stems, leveling } = edit;
  const needed = useMemo(() => blocksOf(parts), [parts]);
  const measuring = useBlocks(source, needed, stems, seeking || !!leveling, halted);
  const { ready } = measuring;
  const power = useMemo(() => ready ? timelinePower({ parts, stems }, knownPower) : null, [ready, parts, stems]);
  const curve = useMemo(() => power && leveling ? levelCurve(power, leveling) : null, [power, leveling]);
  useEffect(() => {
    if (!seeking || !ready) return;
    setSeeking(false);
    const sample = findNoise(parts, block => knownPower(block, stems ? "input" : undefined));
    setMissing(!sample);
    if (sample) commit({ ...edit, denoise: { ...START, sample } });
  });
  return {
    ...measuring, seeking, missing, curve,
    /** Playing has to wait: main would measure first, without a word. */
    waiting: !!leveling && !ready,
    seek: () => { setMissing(false); setSeeking(true); },
    drop: () => { setMissing(false); setSeeking(false); if (edit.denoise) commit({ ...edit, denoise: null }); },
    learn: (sample: NonNullable<Edit["denoise"]>["sample"]) => { setMissing(false); setSeeking(false); commit({ ...edit, denoise: { ...START, ...edit.denoise, sample } }); },
  };
}
export type Sound = ReturnType<typeof useSound>;
