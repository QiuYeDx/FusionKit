import { useEffect, useMemo, useRef, useState } from "react";
import type { Source } from "@/audio-editor/contract";
import { blocksOf, excess, findPauses, loudness, suggestThreshold } from "@/audio-editor/pauses";
import { duration, length, RATE, type Edit, type Span } from "@/audio-editor/timeline";
import { roles, type Role } from "@/audio-recorder/contract";
import { sourceAt } from "@/media-editing/timeline";
import { knownPeaks, readPeaks } from "./peaks";

export interface Pause { span: Span; remove: Span; id: number; on: boolean }

/** The long pauses of the edit as it is now. Nothing is changed here: the user picks and applies. */
export function usePauses({ id, track }: Source, edit: Edit, halted: boolean) {
  const [open, setOpen] = useState(false);
  const [min, setMin] = useState(1);
  const [keep, setKeep] = useState(0.3);
  const [level, setLevel] = useState<number | null>(null);
  const [skipped, setSkipped] = useState(new Set<number>());
  const [failed, setFailed] = useState(false);
  const [, setRead] = useState(0);
  const { parts, stems } = edit;
  const blocks = useMemo(() => blocksOf(parts), [parts]);
  const tracks: readonly (Role | undefined)[] = stems ? roles : [undefined];
  const loaded = open ? blocks.filter(block => tracks.every(role => knownPeaks(block, role))).length : 0;
  const ready = open && loaded === blocks.length;

  useEffect(() => {
    if (!open || halted || ready) return;
    let live = true;
    setFailed(false);
    void (async () => {
      for (const block of blocks) for (const role of stems ? roles : [undefined]) {
        if (!live) return;
        if (knownPeaks(block, role)) continue;
        await readPeaks({ id, track }, block, role);
        if (live) setRead(n => n + 1);
      }
    })().catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
    // `ready` is left out: becoming ready ends the loop by itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, halted, blocks, !stems, id, track]);

  const total = duration(parts);
  const heard = useMemo(() => ready ? loudness({ parts, stems }, knownPeaks) : null, [ready, parts, stems]);
  // Found once: shortening the pauses must not move the line and turn up new ones.
  const suggested = useRef<number | null>(null);
  if (heard && suggested.current === null) suggested.current = suggestThreshold(heard);
  const threshold = level ?? suggested.current ?? -45;
  const pauses = useMemo<Pause[]>(() => heard ? findPauses(heard, threshold, min * RATE, total).map(span => {
    const at = sourceAt(parts, Math.floor((span.start + span.end) / 2));
    return { span, remove: excess(span, keep * RATE, total), id: at, on: !skipped.has(at) };
  }) : [], [heard, threshold, min, keep, total, parts, skipped]);
  const marks = useMemo(() => pauses.map(({ remove, on }) => ({ ...remove, on })), [pauses]);
  const chosen = useMemo(() => pauses.filter(pause => pause.on && length(pause.remove) > 0), [pauses]);

  return {
    open, ready, failed, loaded, count: blocks.length, min, keep, threshold, auto: level === null, pauses, marks, chosen,
    saved: chosen.reduce((sum, { remove }) => sum + length(remove), 0),
    setMin: (value: number) => { setMin(value); if (keep >= value) setKeep(0.3); }, setKeep, setThreshold: setLevel,
    toggle: (pause: Pause) => setSkipped(previous => {
      const next = new Set(previous);
      if (!next.delete(pause.id)) next.add(pause.id);
      return next;
    }),
    all: (on: boolean) => setSkipped(on ? new Set() : new Set(pauses.map(pause => pause.id))),
    start: () => { setFailed(false); setOpen(true); },
    close: () => { setOpen(false); setSkipped(new Set()); setLevel(null); suggested.current = null; },
  };
}
export type Pauses = ReturnType<typeof usePauses>;
