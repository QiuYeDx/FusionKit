import { useMemo, useRef, useState } from "react";
import { blocksOf, excess, findPauses, loudness, suggestThreshold } from "@/audio-editor/pauses";
import { duration, length, RATE, type Edit, type Span } from "@/audio-editor/timeline";
import { sourceAt } from "@/media-editing/timeline";
import { knownPeaks, useBlocks, type Reader } from "./peaks";

export interface Pause { span: Span; remove: Span; id: number; on: boolean }

/**
 * The long pauses of the edit as it is now. Nothing is changed here: the user picks and applies. `align` moves
 * a cut to where the medium can be cut, such as the edge of a frame; it must stay the same function.
 */
export function usePauses(source: Reader, edit: Edit, halted: boolean, align?: (parts: Span[], at: number) => number) {
  const [open, setOpen] = useState(false);
  const [min, setMin] = useState(1);
  const [keep, setKeep] = useState(0.3);
  const [level, setLevel] = useState<number | null>(null);
  const [skipped, setSkipped] = useState(new Set<number>());
  const { parts, stems } = edit;
  const needed = useMemo(() => blocksOf(parts), [parts]);
  const { ready, loaded, count, failed, retry } = useBlocks(source, needed, stems, open, halted);

  const total = duration(parts);
  const heard = useMemo(() => ready ? loudness({ parts, stems }, knownPeaks) : null, [ready, parts, stems]);
  // Found once: shortening the pauses must not move the line and turn up new ones.
  const suggested = useRef<number | null>(null);
  if (heard && suggested.current === null) suggested.current = suggestThreshold(heard);
  const threshold = level ?? suggested.current ?? -45;
  const pauses = useMemo<Pause[]>(() => heard ? findPauses(heard, threshold, min * RATE, total).map(span => {
    const at = sourceAt(parts, Math.floor((span.start + span.end) / 2));
    const remove = excess(span, keep * RATE, total);
    return { span, remove: align ? { start: align(parts, remove.start), end: align(parts, remove.end) } : remove, id: at, on: !skipped.has(at) };
  }) : [], [heard, threshold, min, keep, total, parts, skipped, align]);
  const marks = useMemo(() => pauses.map(({ remove, on }) => ({ ...remove, on })), [pauses]);
  const chosen = useMemo(() => pauses.filter(pause => pause.on && length(pause.remove) > 0), [pauses]);

  return {
    open, ready, failed, loaded, count, retry, min, keep, threshold, auto: level === null, pauses, marks, chosen,
    saved: chosen.reduce((sum, { remove }) => sum + length(remove), 0),
    setMin: (value: number) => { setMin(value); if (keep >= value) setKeep(0.3); }, setKeep, setThreshold: setLevel,
    toggle: (pause: Pause) => setSkipped(previous => {
      const next = new Set(previous);
      if (!next.delete(pause.id)) next.add(pause.id);
      return next;
    }),
    all: (on: boolean) => setSkipped(on ? new Set() : new Set(pauses.map(pause => pause.id))),
    start: () => setOpen(true),
    close: () => { setOpen(false); setSkipped(new Set()); setLevel(null); suggested.current = null; },
  };
}
export type Pauses = ReturnType<typeof usePauses>;
