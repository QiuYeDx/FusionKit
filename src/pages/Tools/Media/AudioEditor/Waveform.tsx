import { memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion } from "motion/react";
import { ArrowUpToLine, ZoomIn, ZoomOut } from "lucide-react";
import type { Draft } from "@/audio-editor/contract";
import { BLOCK, clips, duration, editedAt, formatTime, length, levelAt, RATE, slice, timeline, type Clip, type Edit, type Span } from "@/audio-editor/timeline";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";
import { FADE, MOVE } from "../_shared/controls";
import { Docked } from "../_shared/Docked";
import { share } from "../_shared/morph";
import { useTimelineView, type TimelineView } from "../_shared/useTimelineView";
import { curveAt } from "@/audio-editor/loudness";
import { readBlock } from "./peaks";

const step = RATE / 100;
/** A bar and the space after it, in pixels. */
const BAR = 3;
const GROW_MS = 380;

function levels(peaks: number[]) {
  const result = [Float32Array.from(peaks)];
  for (let level = 1; level <= 3; level++) {
    const prev = result[level - 1];
    const reduced = new Float32Array(Math.ceil(prev.length / 10));
    for (let i = 0; i < prev.length; i++) reduced[Math.floor(i / 10)] = Math.max(reduced[Math.floor(i / 10)], prev[i]);
    result.push(reduced);
  }
  return result;
}

/** The peaks of the visible blocks, loaded in turn, and how far each has grown out of the middle line. */
function usePeaks(draft: Draft, goal: { start: number; size: number }, paused: boolean, role?: "system" | "input") {
  const reduce = useReducedMotionPreference();
  const cache = useRef(new Map<number, { levels: ReturnType<typeof levels>; born: number; key: string }>());
  const [revision, setRevision] = useState(0);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const { id, track, edit: { parts, stems, denoise } } = draft;
  // Only the microphone's side of a double recording is treated.
  const treat = role === "input" || !stems ? denoise : null;
  const key = treat ? [treat.strength, treat.sample.start, treat.sample.end].join() : "";
  const wanted = useRef(treat);
  wanted.current = treat;
  const blocks = useMemo(() => {
    const ids = new Set<number>();
    for (const part of slice(parts, goal.start, goal.start + goal.size)) for (let b = Math.floor(part.start / BLOCK); b * BLOCK < part.end; b++) ids.add(b);
    return Array.from(ids);
  }, [parts, goal]);
  useEffect(() => {
    if (paused) return;
    let live = true;
    setFailed(false);
    async function build() {
      for (const block of blocks) {
        const old = cache.current.get(block);
        if (old?.key === key) continue;
        const denoise = wanted.current;
        const { peaks } = denoise ? await window.audioEditor!.peaks({ id, track, block, role, denoise }) : await readBlock({ id, track }, block, role);
        if (!live && old) return;
        // Kept even if the view has moved on: coming back must not read it again.
        cache.current.set(block, { key, levels: levels(peaks), born: old?.born ?? (reduce ? -GROW_MS : performance.now()) });
        if (!live) return;
        setRevision(n => n + 1);
      }
    }
    void build().catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [id, track, blocks, paused, retry, role, reduce, key]);
  // Redraw while a new block is still growing.
  useEffect(() => {
    const now = performance.now();
    if (!Array.from(cache.current.values()).some(entry => now - entry.born < GROW_MS)) return;
    const next = requestAnimationFrame(() => setRevision(n => n + 1));
    return () => cancelAnimationFrame(next);
  }, [revision]);
  const loaded = blocks.filter(block => cache.current.get(block)?.key === key).length;
  return { cache, revision, failed, retry: () => setRetry(n => n + 1), loaded, count: blocks.length };
}

type Volume = Pick<Edit, "levels" | "fadeIn" | "fadeOut"> & { curve?: Float32Array };
/** What the bars are drawn with: they swell and shrink to a new volume, and follow a slider at once. */
function useVolume({ levels, fadeIn, fadeOut }: Volume, curve?: Float32Array) {
  const reduce = useReducedMotionPreference();
  const next = useMemo(() => ({ levels, fadeIn, fadeOut, curve }), [levels, fadeIn, fadeOut, curve]);
  const state = useRef({ from: next, to: next, at: -Infinity });
  const [, redraw] = useState(0);
  const now = performance.now();
  if (state.current.to !== next) state.current = { from: state.current.to, to: next, at: reduce || now - state.current.at < 200 ? -Infinity : now };
  const { from, to, at } = state.current;
  const part = Math.min(1, (now - at) / 260);
  useEffect(() => {
    if (part >= 1) return;
    const id = requestAnimationFrame(() => redraw(n => n + 1));
    return () => cancelAnimationFrame(id);
  });
  return { from, to, part: 1 - (1 - part) ** 3 };
}
function volumeAt({ levels, fadeIn, fadeOut, curve }: Volume, source: number, output: number, total: number) {
  const half = total / 2;
  return (levels.length ? levelAt(levels, source) / 100 : 1) * (curve ? curveAt(curve, output) : 1)
    * Math.min(1, fadeIn ? output / Math.min(fadeIn, half) : 1, fadeOut ? (total - output) / Math.min(fadeOut, half) : 1);
}

const Bars = memo(function Bars({ draft, curve, frame, width, paused, role }: { curve?: Float32Array; role?: "system" | "input"; draft: Draft; frame: TimelineView; width: number; paused: boolean }) {
  const { t } = useTranslation("recorder");
  const { cache, revision, failed, retry, loaded, count } = usePeaks(draft, frame.goal, paused, role);
  const { view, shape, segments, progress } = frame;
  const { from: before, to: after, part: mix } = useVolume(draft.edit, curve);
  const paths = useMemo(() => {
    const bars = Math.max(1, Math.floor(width / BAR));
    const frames = view.size / bars;
    const now = performance.now();
    // Bars belong to the timeline, not to the window: while it pans they slide and keep their height.
    const first = Math.ceil(view.start / frames);
    let still = "", moving = "", i = 0;
    for (let k = first; k * frames < Math.min(shape.total, view.start + view.size); k++) {
      const from = k * frames, to = from + frames;
      while (i < segments.length - 1 && shape.offsets[i + 1] <= from) i++;
      let peak = -1, part = 1, source = 0;
      for (let j = i; j < segments.length && shape.offsets[j] < to; j++) {
        const visible = share(segments[j], progress);
        if (visible <= 0) continue;
        const { start, end } = segments[j];
        const a = start + Math.max(0, from - shape.offsets[j]) / visible;
        const b = Math.min(end, start + (to - shape.offsets[j]) / visible);
        if (a >= b) continue;
        if (j === i) part = visible;
        if (peak < 0) source = (a + b) / 2;
        const level = Math.min(3, Math.max(0, Math.floor(Math.log10((b - a) / step))));
        const unit = step * 10 ** level;
        for (let at = Math.floor(a / unit) * unit; at < b; at += unit) {
          const entry = cache.current.get(Math.floor(at / BLOCK));
          if (!entry) continue;
          const age = Math.min(1, (now - entry.born) / GROW_MS);
          peak = Math.max(peak, (entry.levels[level][Math.floor(at % BLOCK / unit)] ?? 0) * (1 - (1 - age) ** 3) ** 2);
        }
      }
      if (peak < 0) continue;
      const middle = from + frames / 2;
      const volume = volumeAt(before, source, middle, shape.total) * (1 - mix) + volumeAt(after, source, middle, shape.total) * mix;
      const height = Math.max(0.8, Math.sqrt(Math.max(0, Math.min(1, peak * volume))) * 46);
      const x = Math.round((from - view.start) / frames * BAR * 2) / 2 + 1;
      const bar = "M" + x + " " + (50 - height).toFixed(1) + "v" + (height * 2).toFixed(1);
      if (part < 1) moving += bar; else still += bar;
    }
    return { still, moving, opacity: Math.min(1, ...segments.map(s => share(s, progress)).filter(n => n > 0)) };
  }, [cache, revision, width, view, shape, segments, progress, before, after, mix]);
  return <>
    <svg aria-hidden data-testid="editor-wave" className={role === "input" ? "absolute inset-0 size-full text-sky-600 dark:text-sky-400" : "absolute inset-0 size-full text-[var(--tool-media)]"}
      viewBox={`0 0 ${width || 1} 100`} preserveAspectRatio="none" fill="none" stroke="currentColor" strokeWidth="2">
      <path d={paths.still} />
      {paths.moving && <path d={paths.moving} opacity={paths.opacity} />}
    </svg>
    {failed ? <button type="button" className="absolute right-2 top-2 z-20 rounded-md border bg-card px-2 py-1 text-xs text-destructive shadow-xs hover:bg-muted" onPointerDown={e => e.stopPropagation()} onClick={retry}>{t("editor.retry")}</button>
      : loaded < count && !paused && <motion.span className="pointer-events-none absolute right-2 top-2 rounded-md bg-card/85 px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground"
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ ...FADE, delay: 0.35 }}>{t("editor.loading")} {loaded}/{count}</motion.span>}
  </>;
});

const STEPS = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 28800, 86400];
/** Marks on round times; they slide and thin out with the view instead of being relabelled in place. */
function Ruler({ view, width, total }: { view: { start: number; size: number }; width: number; total: number }) {
  if (!width) return <div className="h-5" />;
  const every = (STEPS.find(seconds => seconds * RATE / view.size * width >= 84) ?? 86400) * RATE;
  const marks: number[] = [];
  for (let at = Math.ceil(view.start / every) * every; at <= Math.min(total, view.start + view.size); at += every) marks.push(at);
  return <div aria-hidden className="relative h-5 overflow-hidden font-mono text-[10px] leading-4 text-muted-foreground">
    {marks.map(at => {
      const x = (at - view.start) / view.size * width;
      return <span key={at} className="absolute bottom-0 h-1.5 border-l border-foreground/25" style={{ left: x }}>
        {x < width - 44 && <span className="absolute bottom-0.5 left-1 whitespace-nowrap">{formatTime(at).slice(0, every < RATE ? -1 : -4)}</span>}
      </span>;
    })}
  </div>;
}

/** More clips than this change at once instead of each moving. */
const MANY = 60;

/** Drag, or use the arrow keys, to move along a zoomed timeline. */
function Scroller({ frame, label }: { frame: TimelineView; label: string }) {
  const drag = useRef<{ x: number; start: number } | null>(null);
  const { goal, view, total, fitted, show } = frame;
  const left = Math.max(0, view.start / total), size = Math.min(1 - left, view.size / total);
  return <div className="relative mt-1 h-2 transition-opacity duration-200" style={{ opacity: fitted ? 0 : 1 }} aria-hidden={fitted || undefined}>
    <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-muted" />
    <div role="scrollbar" aria-orientation="horizontal" aria-controls="media-timeline" aria-label={label} tabIndex={fitted ? -1 : 0}
      aria-valuemin={0} aria-valuemax={total - goal.size} aria-valuenow={Math.round(goal.start)}
      className="group absolute inset-y-0 cursor-grab touch-none outline-none active:cursor-grabbing" style={{ left: left * 100 + "%", width: `max(24px, ${size * 100}%)`, pointerEvents: fitted ? "none" : undefined }}
      onPointerDown={e => { drag.current = { x: e.clientX, start: goal.start }; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={e => {
        if (!drag.current) return;
        const width = e.currentTarget.parentElement!.clientWidth;
        show({ size: goal.size, start: drag.current.start + (e.clientX - drag.current.x) / width * total }, false);
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onKeyDown={e => {
        const direction = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
        if (!direction) return;
        e.preventDefault(); e.stopPropagation();
        show({ size: goal.size, start: goal.start + direction * goal.size / 4 });
      }}>
      <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-foreground/30 transition-[height,background-color] duration-150 group-hover:h-1.5 group-hover:bg-foreground/45 group-focus-visible:h-1.5 group-focus-visible:bg-ring group-active:h-1.5 group-active:bg-foreground/55" />
    </div>
  </div>;
}

const Clips = memo(function Clips({ items, selection, onPick }: { items: Clip[]; selection: Span; onPick: (clip: Span) => void }) {
  const reduce = useReducedMotionPreference();
  return <DialogTransition transitionKey="clips" stageClassName="pt-2">{items.length > 1 ? <div className="relative flex gap-1 overflow-x-auto pb-1">
    <AnimatePresence initial={false} mode="popLayout">
      {items.map((part, i) => <motion.button type="button" data-testid="editor-clip" key={part.source.start} layout={reduce || items.length > MANY ? false : "position"} layoutDependency={items}
        className="shrink-0 rounded-md border px-2 py-1 text-xs tabular-nums transition-colors hover:bg-muted aria-pressed:border-[color-mix(in_oklab,var(--tool-media)_45%,var(--border))] aria-pressed:bg-[color-mix(in_oklab,var(--tool-media)_10%,transparent)]"
        initial={{ opacity: 0, scale: reduce ? 1 : 0.92 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: reduce ? 1 : 0.94, transition: { duration: 0.1 } }}
        transition={{ ...FADE, layout: MOVE }}
        aria-pressed={selection.start === part.start && selection.end === part.end} onClick={() => onPick({ start: part.start, end: part.end })}>
        <span className="text-muted-foreground">{i + 1}</span> {part.name && <span className="mr-0.5 font-medium">{part.name}</span>} <span className={part.name ? "text-muted-foreground" : ""}>{formatTime(length(part)).slice(0, -2)}</span>
      </motion.button>)}
    </AnimatePresence>
  </div> : null}</DialogTransition>;
});

export interface FilmProps { frame: TimelineView; width: number;
  /** Drawn in less height. */
  low?: boolean }
/** A stretch of the edited timeline a panel points at; `on`: it will be acted on. */
export interface Mark extends Span { on: boolean }

/**
 * The timeline of an edit, for sound (bars) or a picture (`film`): the ruler, the selection and its
 * handles, the playhead, and the clips. A cut closes in front of the user, so what went is never a guess.
 */
export function Waveform({ draft, cursor, change, paused, stop, film, stepFrame, leading, actions, marks, labels, flags, flagLabels, audition, curve, extra }: {
  extra?: Span[];
  /** Moments of the source to jump to, set while it was recorded. */
  flags?: number[]; flagLabels?: string[]; audition?: (at: number) => void;
  /** Stretches of the source with something of their own to say, such as their speed. */
  labels?: (Span & { text: string })[];
  /** The volume leveling gives each step of the timeline. */
  curve?: Float32Array;
  marks?: Mark[];
  film?: (props: FilmProps) => ReactNode;
  stepFrame?: (value: number, delta: number) => number;
  /** In front of the time, and between it and the zoom. */
  leading?: ReactNode; actions?: ReactNode;
  draft: Draft; cursor: number; change: (edit: Edit) => void; paused: boolean; stop: () => void;
}) {
  const { t } = useTranslation("recorder");
  const { edit } = draft;
  const frame = useTimelineView(edit.parts);
  const { view, goal, total, place, show, aim, segments, progress, shape, fitted } = frame;
  const surface = useRef<HTMLDivElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = surface.current!;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const drag = useRef<{ anchor: number; x: number; handle: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const lastCursor = useRef(cursor);
  useEffect(() => {
    // Manual scrolling must leave the view alone until the cursor next moves.
    if (lastCursor.current !== cursor && !drag.current && (cursor < goal.start || cursor > goal.start + goal.size)) {
      // Playback runs over the edge: turn the page. Anything else is a jump: put it in the middle.
      const over = cursor - goal.start - goal.size;
      show({ size: goal.size, start: over > 0 && over < goal.size / 8 ? cursor - goal.size * 0.06 : cursor - goal.size / 2 });
    }
    lastCursor.current = cursor;
  }, [cursor, goal, show]);

  const percent = (value: number, end = false) => place(value, end) * 100 + "%";
  const timeAt = (clientX: number) => {
    const rect = surface.current!.getBoundingClientRect();
    return Math.max(0, Math.min(total, Math.round(view.start + Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * view.size)));
  };
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    stop();
    const handle = (e.target as HTMLElement).dataset.handle;
    const anchor = handle === "start" ? edit.selection.end : handle === "end" ? edit.selection.start : timeAt(e.clientX);
    drag.current = { anchor, x: e.clientX, handle: !!handle };
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
    // Focus for the arrow keys; the ring is for those who came by keyboard.
    e.currentTarget.dataset.pointer = "";
    e.currentTarget.focus({ preventScroll: true });
    if (!handle) change({ ...edit, cursor: anchor });
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const at = timeAt(e.clientX);
    if (ghost.current) {
      const rect = e.currentTarget.getBoundingClientRect();
      const x = Math.min(rect.width, Math.max(0, e.clientX - rect.left));
      ghost.current.style.transform = `translateX(${x}px)`;
      const label = ghost.current.firstElementChild as HTMLElement;
      label.textContent = formatTime(at);
      label.style.transform = `translateX(${x > rect.width - 84 ? "calc(-100% - 6px)" : "6px"})`;
    }
    if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const { anchor, x, handle } = drag.current;
    if (!handle && Math.abs(e.clientX - x) < 2) return;
    change({ ...edit, cursor: at, selection: { start: Math.min(anchor, at), end: Math.max(anchor, at) } });
    if (handle) audition?.(at);
  }
  function zoomTo(size: number) {
    const inside = cursor >= goal.start && cursor <= goal.start + goal.size;
    const ratio = inside ? (cursor - goal.start) / goal.size : 0.5;
    show({ size, start: (inside ? cursor : goal.start + goal.size / 2) - ratio * size });
  }
  // Pinching a trackpad arrives as a wheel with Ctrl. React's wheel listener is passive and could not keep the page still.
  const wheel = useRef<(e: WheelEvent) => void>(() => undefined);
  wheel.current = e => {
    const rect = surface.current!.getBoundingClientRect();
    const goal = aim();
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      const size = Math.min(total, Math.max(Math.min(RATE, total), goal.size * Math.exp(Math.max(-40, Math.min(40, e.deltaY)) * 0.012)));
      // A mouse wheel comes in big steps and gets a spring; a pinch is already continuous.
      show({ size, start: goal.start + ratio * (goal.size - size) }, Math.abs(e.deltaY) >= 40);
      return;
    }
    const delta = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
    if (fitted || Math.abs(delta) <= Math.abs(e.shiftKey ? 0 : e.deltaY)) return;
    e.preventDefault();
    show({ size: goal.size, start: goal.start + delta / rect.width * goal.size }, false);
  };
  useEffect(() => {
    const element = surface.current!;
    const listen = (e: WheelEvent) => wheel.current(e);
    element.addEventListener("wheel", listen, { passive: false });
    return () => element.removeEventListener("wheel", listen);
  }, []);
  const pickRef = useRef<(clip: Span) => void>(() => undefined);
  pickRef.current = clip => { stop(); change({ ...edit, selection: clip, cursor: clip.start }); };
  const pick = useCallback((clip: Span) => pickRef.current(clip), []);

  const selected = length(edit.selection);
  const items = useMemo(() => clips({ parts: edit.parts, glue: edit.glue, names: edit.names }), [edit.parts, edit.glue, edit.names]);
  const seams = useMemo(() => {
    const glued = new Set(edit.glue);
    return timeline(edit.parts).slice(1).map(p => ({ start: p.start, source: p.source.start, glued: glued.has(p.source.start) }));
  }, [edit.parts, edit.glue]);
  /** Only what is on screen, and never so many that they become a wall. */
  const shownSeams = seams.filter(p => p.start >= view.start && p.start <= view.start + view.size);
  const packed = !!marks && marks.filter(m => m.end >= view.start && m.start <= view.start + view.size).length * 8 > width;
  const dense = shownSeams.length * 6 > width;
  const pinned = useMemo(() => (flags ?? []).flatMap((source, i) => {
    const at = editedAt(edit.parts, source);
    return at === null ? [] : [{ source, at, number: i + 1 }];
  }), [flags, edit.parts]);
  const shownFlags = pinned.filter(flag => flag.at >= view.start && flag.at <= view.start + view.size);
  const spanAt = (a: number, b: number) => {
    const from = Math.max(-0.01, a), to = Math.min(1.01, b);
    return from < to ? { left: from * 100 + "%", width: (to - from) * 100 + "%" } : null;
  };
  const ends = Math.floor(duration(edit.parts) / 2);
  const left = place(edit.selection.start), right = place(edit.selection.end, true);
  const zoom = total / goal.size;
  return <Docked>{(docked, back) => <div className="min-w-0 flex-1">
    <div className={(docked ? "mb-0.5" : "mb-1.5") + " flex flex-wrap items-center gap-x-3 gap-y-2"}>
      {leading}
      <div className="flex min-w-0 items-baseline gap-1 font-mono text-xs tabular-nums">
        <span data-testid="editor-cursor" className="text-sm font-medium">{formatTime(cursor)}</span><span className="text-muted-foreground">/</span>
        <span data-testid="editor-duration" className="text-muted-foreground">{formatTime(total)}</span>
      </div>
      <div className="ml-auto flex items-center gap-1">
        {!docked && actions}
        <StudioIconButton label={t("editor.zoomOut")} data-testid="editor-zoom-out" disabled={fitted} onClick={() => zoomTo(goal.size * 2)}><ZoomOut /></StudioIconButton>
        <button type="button" data-testid="editor-zoom" title={t("editor.fit")} aria-label={t("editor.fit")} disabled={fitted}
          className="h-7 min-w-10 rounded-md text-xs tabular-nums text-muted-foreground outline-none transition-colors enabled:hover:bg-muted enabled:hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" onClick={() => show(null)}>
          {zoom < 10 ? Number(zoom.toFixed(1)) : Math.round(zoom)}×
        </button>
        <StudioIconButton label={t("editor.zoomIn")} data-testid="editor-zoom-in" disabled={goal.size <= RATE} onClick={() => zoomTo(goal.size / 2)}><ZoomIn /></StudioIconButton>
        {docked && <StudioIconButton label={t("editor.back_to_timeline")} data-testid="editor-undock" onClick={back}><ArrowUpToLine /></StudioIconButton>}
      </div>
    </div>
    <Ruler view={view} width={width} total={shape.total} />
    <div ref={surface} id="media-timeline" role="slider" tabIndex={0} data-testid="editor-timeline" data-moving={progress < 1 || undefined}
      aria-label={t("editor.seek")} aria-valuemin={0} aria-valuemax={total} aria-valuenow={cursor} aria-valuetext={formatTime(cursor)}
      className={(docked ? "h-20" : "h-36") + " group/line relative cursor-crosshair touch-none select-none overflow-hidden rounded-lg border bg-muted/35 outline-none focus-visible:not-data-pointer:ring-2 focus-visible:not-data-pointer:ring-ring focus-visible:not-data-pointer:ring-offset-2 focus-visible:not-data-pointer:ring-offset-card"}
      onPointerDown={begin} onPointerMove={move} onLostPointerCapture={() => { drag.current = null; setDragging(false); }}
      onKeyDown={e => {
        delete e.currentTarget.dataset.pointer;
        const step = e.shiftKey ? RATE : RATE / 100;
        const at = e.key === "ArrowLeft" ? (stepFrame ? stepFrame(cursor, -1) : cursor - step) :
          e.key === "ArrowRight" ? (stepFrame ? stepFrame(cursor, 1) : cursor + step) : e.key === "Home" ? 0 : e.key === "End" ? total : null;
        if (at !== null) {
          e.preventDefault();
          stop();
          change({ ...edit, cursor: Math.max(0, Math.min(total, at)) });
        }
      }}>
      {!film && !edit.stems && <div className="absolute inset-x-0 top-1/2 border-t" />}
      {film ? film({ frame, width, low: docked }) : edit.stems ? (["system", "input"] as const).map(role => {
        const stem = edit.stems![role];
        return <div key={role} className="relative h-1/2 transition-opacity duration-200 first:border-b" style={{ opacity: stem.muted || !stem.gain ? 0.3 : 1 }}>
          <Bars draft={draft} curve={curve} frame={frame} width={width} paused={paused} role={role} />
          {stem.silence.map(mute => {
            const a = (shape.at(mute.start) - view.start) / view.size, b = (shape.at(mute.end) - view.start) / view.size;
            return b > a ? <motion.div key={mute.start} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={FADE} className="absolute inset-y-0 border-x bg-card/85" style={{ left: a * 100 + "%", width: (b - a) * 100 + "%" }} /> : null;
          })}
          <span className="absolute left-1.5 top-1.5 rounded bg-card/90 px-1 text-[10px] leading-4">{role === "input" ? t("input.source") : t("input.system")}</span>
        </div>;
      }) : <Bars draft={draft} curve={curve} frame={frame} width={width} paused={paused} />}
      {progress < 1 && segments.map((segment, i) => segment.to < segment.from && <div key={segment.start} className="absolute inset-y-0 bg-destructive/20"
        style={{ left: (shape.offsets[i] - view.start) / view.size * 100 + "%", width: length(segment) * share(segment, progress) / view.size * 100 + "%", opacity: 1 - progress }} />)}
      {marks?.map(mark => {
        const style = spanAt(place(mark.start), place(mark.end, true));
        return style && <div key={mark.start} data-testid="editor-mark" className={"pointer-events-none absolute bottom-0 transition-colors duration-200 " + (packed ? "h-2 " : "h-full ") + (film ? mark.on ? "bg-black/60" : "bg-black/20" : mark.on ? "bg-amber-500/25" : "bg-foreground/5")} style={style} />;
      })}
      {labels?.map(label => {
        const style = spanAt((shape.at(label.start) - view.start) / view.size, (shape.at(label.end) - view.start) / view.size);
        return style && <motion.div key={label.start} data-testid="editor-label" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={FADE}
          className="pointer-events-none absolute inset-y-0 border-x border-t-4 border-sky-500/90 bg-sky-500/10" style={style}>
          {parseFloat(style.width) / 100 * width > 34 && <span className="absolute left-1 top-1 rounded bg-sky-600 px-1 text-[10px] leading-4 tabular-nums text-white">{label.text}</span>}
        </motion.div>;
      })}
      {shownFlags.map(({ source, at, number }) => <button type="button" key={source} data-testid="editor-flag" tabIndex={-1} title={[flagLabels?.[number - 1], t("item.mark_at", { number, time: formatTime(at).slice(0, -4) })].filter(Boolean).join(" · ")}
        aria-label={[flagLabels?.[number - 1], t("item.mark_at", { number, time: formatTime(at).slice(0, -4) })].filter(Boolean).join(" · ")} className="absolute top-0 z-10 h-5 w-4 -translate-x-px cursor-pointer text-[var(--tool-media)] outline-none before:absolute before:left-0 before:top-0 before:h-36 before:border-l before:border-current before:opacity-45"
        style={{ left: percent(at) }} onPointerDown={e => e.stopPropagation()} onClick={() => { stop(); change({ ...edit, cursor: at }); }}>
        <svg aria-hidden viewBox="0 0 12 12" className="absolute left-0 top-0 size-3 transition-transform duration-150 hover:scale-125 origin-top-left"><path d="M0 0L11 5L0 10z" fill="currentColor" /></svg>
      </button>)}
      {extra?.map((range, i) => {
        const a = (shape.at(range.start) - view.start) / view.size;
        const b = (shape.at(range.end) - view.start) / view.size;
        const style = spanAt(a, Math.max(b, a + 3 / Math.max(width, 1)));
        return style && <div key={i} aria-hidden data-testid="trim-extra" style={style}
          className="pointer-events-none absolute inset-y-0 border-x border-amber-500/70 bg-[repeating-linear-gradient(135deg,transparent_0_4px,rgba(245,158,11,.4)_4px_7px)]" />;
      })}
      {edit.levels.map(level => {
        const style = spanAt((shape.at(level.start) - view.start) / view.size, (shape.at(level.end) - view.start) / view.size);
        return style && <motion.div key={level.start} data-testid="editor-level" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={FADE}
          className={"pointer-events-none absolute inset-y-0 border-x border-foreground/20 " + (level.gain ? "" : "bg-[repeating-linear-gradient(135deg,transparent_0_5px,color-mix(in_oklab,var(--foreground)_9%,transparent)_5px_6px)]")} style={style}>
          {parseFloat(style.width) / 100 * width > 40 && <span className="absolute bottom-1.5 left-1.5 rounded bg-card/90 px-1 text-[10px] leading-4 tabular-nums">{level.gain ? level.gain + "%" : t("editor.mute")}</span>}
        </motion.div>;
      })}
      {(["fadeIn", "fadeOut"] as const).map(side => {
        const size = Math.min(edit[side], ends);
        const style = size > 0 && spanAt(side === "fadeIn" ? place(0) : place(total - size), side === "fadeIn" ? place(size, true) : place(total, true));
        // On pictures as the dark they come out of; on bars as the line they grow along.
        if (style && film) return <motion.div key={side} data-testid={"editor-" + side} aria-hidden initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={FADE}
          className={"pointer-events-none absolute top-0 bottom-5 from-black/80 to-transparent " + (side === "fadeIn" ? "bg-linear-to-r" : "bg-linear-to-l")} style={style} />;
        return style && <motion.svg key={side} aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={FADE}
          className="pointer-events-none absolute inset-y-0 h-full text-foreground/45" style={style}>
          <path d={side === "fadeIn" ? "M0 50L100 3M0 50L100 97" : "M100 50L0 3M100 50L0 97"} fill="none" stroke="currentColor" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        </motion.svg>;
      })}
      {shownSeams.map(p => p.glued ? !dense && <i key={p.source} style={{ left: percent(p.start) }} className="pointer-events-none absolute bottom-0 h-2 border-l border-foreground/35" />
        : seams.length > MANY ? <i key={p.source} style={{ left: percent(p.start) }} className="pointer-events-none absolute inset-y-0 border-l border-dashed border-foreground/55" />
        : <motion.i key={p.source} initial={{ opacity: 0, scaleY: 0.4 }} animate={{ opacity: 1, scaleY: 1 }} transition={{ ...FADE, delay: 0.12 }}
          style={{ left: percent(p.start) }} className="pointer-events-none absolute inset-y-0 border-l border-dashed border-foreground/55" />)}
      <AnimatePresence>
        {selected > 0 && <motion.div key="selection" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }}
          className={"pointer-events-none absolute inset-y-0 bg-[color-mix(in_oklab,var(--tool-media)_20%,transparent)]" + (film ? " border-y-[3px] border-[var(--tool-media)]" : "")} style={{ left: left * 100 + "%", width: Math.max(0, right - left) * 100 + "%" }}>
          {(right - left) * width > 88 && <span className="absolute bottom-1.5 left-1/2 -translate-x-1/2 rounded-md bg-card/90 px-1.5 py-0.5 font-mono text-[10px] tabular-nums shadow-xs">{formatTime(selected)}</span>}
        </motion.div>}
      </AnimatePresence>
      <div ref={ghost} aria-hidden className={"pointer-events-none absolute inset-y-0 left-0 w-px bg-foreground/35 opacity-0 transition-opacity duration-150 " + (dragging ? "" : "group-hover/line:opacity-100")}>
        <span className={"absolute top-1.5 block whitespace-nowrap rounded-md bg-card/90 px-1.5 py-0.5 font-mono text-[10px] tabular-nums shadow-xs" + (film ? " hidden" : "")} />
      </div>
      {selected > 0 && (["start", "end"] as const).map(side => <div key={side} data-handle={side} className="group/handle absolute inset-y-0 w-4 -translate-x-1/2 cursor-ew-resize before:absolute before:inset-y-0 before:left-1/2 before:w-0.5 before:-translate-x-1/2 before:bg-[var(--tool-media)]"
        style={{ left: (side === "start" ? left : right) * 100 + "%" }}>
        <i className="pointer-events-none absolute left-1/2 top-1/2 flex h-8 w-2.5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-[var(--tool-media)] shadow-sm transition-transform duration-150 after:h-3 after:w-0.5 after:rounded-full after:bg-white/80 group-hover/handle:scale-110 group-active/handle:scale-125 motion-reduce:transition-none" />
      </div>)}
      <i className="pointer-events-none absolute inset-y-0 w-px bg-foreground before:absolute before:left-1/2 before:-translate-x-1/2 before:border-x-[5px] before:border-t-[7px] before:border-x-transparent before:border-t-foreground" style={{ left: percent(cursor) }} />
    </div>
    <Scroller frame={frame} label={t("editor.scroll")} />
    {!docked && <Clips items={items} selection={edit.selection} onPick={pick} />}
  </div>}</Docked>;
}
