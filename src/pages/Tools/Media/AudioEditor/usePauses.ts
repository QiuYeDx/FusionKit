import { useMemo, useRef, useState } from "react";
import { blocksOf, excess, findPauses, loudness, suggestThreshold } from "@/audio-editor/pauses";
import { duration, length, RATE, type Edit, type Span } from "@/audio-editor/timeline";
import { protectedPauses } from "@/media-editing/review";
import type { Captions } from "@/media-editing/timeline";
import { sourceAt } from "@/media-editing/timeline";
import { knownPeaks, useBlocks, type Reader } from "./peaks";

export interface Pause { span: Span; remove: Span; id: number; on: boolean; protected: boolean }

/**
 * The long pauses of the edit as it is now. Nothing is changed here: the user picks and applies. `align` moves
 * a cut to where the medium can be cut, such as the edge of a frame; it must stay the same function.
 */
export function usePauses(source: Reader, edit: Edit, halted: boolean, align?: (parts: Span[], at: number) => number, captions?: Captions, markers?: number[]) {
  const [open, setOpen] = useState(false);
  const [min, setMin] = useState(1);
  const [keep, setKeep] = useState(0.3);
  const [level, setLevel] = useState<number | null>(null);
  const [gentle, setGentle] = useState(false);
  const [choices, setChoices] = useState(new Map<number, boolean>());
  const protectedAt = useMemo(() => protectedPauses(edit, captions?.cues ?? [], markers ?? []),
    [edit.parts, edit.protectedRanges, markers, captions]);
  const { parts, stems } = edit;
  const needed = useMemo(() => blocksOf(parts), [parts]);
  const { ready, loaded, count, failed, retry } = useBlocks(source, needed, stems, open, halted);

  const total = duration(parts);
  const heard = useMemo(() => ready ? loudness({ parts, stems }, knownPeaks) : null, [ready, parts, stems]);
  // Found once: shortening the pauses must not move the line and turn up new ones.
  const suggested = useRef<number | null>(null);
  if (heard && suggested.current === null) suggested.current = suggestThreshold(heard);
  const threshold = level ?? (gentle ? Math.min(-52, suggested.current ?? -52) : suggested.current ?? -45);
  const pauses = useMemo<Pause[]>(() => heard ? findPauses(heard, threshold, min * RATE, total).map(span => {
    const at = sourceAt(parts, Math.floor((span.start + span.end) / 2));
    const remove = excess(span, keep * RATE, total);
    const protectedRange = protectedAt(span);
    const on = choices.get(at) ?? (!gentle || (!!captions && !protectedRange));
    return { span, protected: protectedRange, remove: align ? { start: align(parts, remove.start), end: align(parts, remove.end) } : remove, id: at, on };
  }) : [], [heard, threshold, min, keep, total, parts, choices, align, protectedAt, gentle, captions]);
  const marks = useMemo(() => pauses.map(({ remove, on }) => ({ ...remove, on })), [pauses]);
  const chosen = useMemo(() => pauses.filter(pause => pause.on && length(pause.remove) > 0), [pauses]);

  return {
    gentle, hasText: !!captions, setGentle: (value: boolean) => { setGentle(value); setChoices(new Map()); setLevel(null); },
    open, ready, failed, loaded, count, retry, min, keep, threshold, auto: level === null, pauses, marks, chosen,
    saved: chosen.reduce((sum, { remove }) => sum + length(remove), 0),
    setMin: (value: number) => { setMin(value); if (keep >= value) setKeep(0.3); }, setKeep, setThreshold: setLevel,
    toggle: (pause: Pause) => setChoices(previous => new Map(previous).set(pause.id, !pause.on)),
    all: (on: boolean) => setChoices(new Map(pauses.map(pause => [pause.id, on]))),
    start: () => setOpen(true),
    close: () => { setOpen(false); setChoices(new Map()); setLevel(null); suggested.current = null; },
  };
}
export type Pauses = ReturnType<typeof usePauses>;
