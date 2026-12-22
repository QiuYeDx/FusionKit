import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { animate, frame, useMotionValue, type MotionValue } from "motion/react";
import { duration, RATE, timeline, type Span } from "@/audio-editor/timeline";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";
import { springFor } from "./controls";
import { geometry, retarget, steady } from "./morph";

export interface View { start: number; size: number }
const SPRING = springFor(0.34);

/**
 * What part of the timeline is on screen, and how it gets there. Zooming, paging and the closing of a
 * cut all run on springs that keep their speed, so a second click midway continues the movement.
 * `goal` is where the view is heading (what to load); `view` and `place` are this frame.
 */
export function useTimelineView(parts: Span[]) {
  const total = duration(parts);
  const reduce = useReducedMotionPreference();
  const start = useMotionValue(0);
  const size = useMotionValue(total);
  const progress = useMotionValue(1);
  const segments = useRef(steady(parts));
  const known = useRef(parts);
  /** null: the whole timeline, whatever its length becomes. */
  const [goal, setGoal] = useState<View | null>(null);
  const latest = useRef(goal);
  const read = () => ({ start: start.get(), size: size.get(), progress: progress.get(), segments: segments.current });
  const [now, setNow] = useState(read);
  // Several values change in one frame; they are shown together, once.
  const flush = useRef(() => setNow(read())).current;

  const run = useCallback((value: MotionValue<number>, target: number, smooth: boolean, rest: number) => {
    value.stop();
    if (!smooth) { value.jump(target); flush(); return; }
    animate(value, target, { ...SPRING, restDelta: rest, restSpeed: rest * 20, onUpdate: () => frame.postRender(flush) });
  }, [flush]);

  const show = useCallback((next: View | null, smooth = true) => {
    const all = duration(known.current);
    const width = next ? Math.min(all, Math.max(Math.min(RATE, all), next.size)) : all;
    const target = width >= all ? null : { size: width, start: Math.min(all - width, Math.max(0, next!.start)) };
    latest.current = target;
    setGoal(previous => previous?.start === target?.start && previous?.size === target?.size ? previous : target);
    run(size, width, smooth && !reduce, width / 4000);
    run(start, target?.start ?? 0, smooth && !reduce, width / 4000);
  }, [run, start, size, reduce]);

  /** The goal as of this very moment: several wheel events can arrive before React shows the first. */
  const aim = useCallback((): View => latest.current ?? { start: 0, size: duration(known.current) }, []);

  useLayoutEffect(() => {
    if (known.current === parts) return;
    segments.current = retarget(segments.current, progress.get(), parts);
    known.current = parts;
    progress.jump(0);
    run(progress, 1, !reduce && segments.current.some(({ from, to }) => from !== to), 0.0005);
    show(latest.current);
  }, [parts, progress, run, show, reduce]);

  const shape = useMemo(() => geometry(now.segments, now.progress), [now.segments, now.progress]);
  const clips = useMemo(() => timeline(parts), [parts]);
  const view = useMemo(() => ({ start: now.start, size: now.size }), [now.start, now.size]);
  /** Where a time of the edit is on screen, 0 to 1. At a seam `end` means the near side of it. */
  const place = useCallback((time: number, end = false) => {
    let low = 0, high = clips.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (end ? clips[middle].end >= time : clips[middle].end > time) high = middle;
      else low = middle + 1;
    }
    const clip = clips[low];
    return (shape.at(clip.source.start + time - clip.start) - view.start) / view.size;
  }, [clips, shape, view]);
  const target = useMemo(() => goal ?? { start: 0, size: total }, [goal, total]);
  // One identity per frame of the view: the bars and pictures redraw for that, not for the playhead.
  return useMemo(() => ({ view, place, shape, segments: now.segments, progress: now.progress, goal: target, fitted: goal === null, total, show, aim }),
    [view, place, shape, now.segments, now.progress, target, goal, total, show, aim]);
}
export type TimelineView = ReturnType<typeof useTimelineView>;
