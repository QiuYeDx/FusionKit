import { memo, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { formatTime, length, type Span } from "@/audio-editor/timeline";
import type { VideoProject } from "@/media-editing/contract";
import { outputSize, type Look } from "@/media-editing/look";
import { lowerBound, snap, sourceAt } from "@/media-editing/timeline";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";
import type { FilmProps } from "../AudioEditor/Waveform";
import { share } from "../_shared/morph";
import type { PlayerMode, Player } from "./player";
import { Thumbnails } from "./thumbnails";

/** A tile is at least this wide, and at most twice; upright pictures get narrower ones, or little of them would be seen. */
const TILE = 96, NARROW = 52;
const FADE_MS = 200;

/** Tiles sit on round times of the source, so a zoom, a pan or a cut meets the same pictures again. */
function frameOf(project: VideoProject, tile: number, step: number) {
  const { frames, keys } = project;
  const last = frames.length - 2;
  const start = frames[Math.max(0, Math.min(last, lowerBound(frames, tile * step)))];
  // A whole frame is there at once; any other needs all since the last whole one.
  const key = keys[lowerBound(keys, tile * step)];
  return key !== undefined && key < (tile + 1) * step ? key : start;
}

/** The pictures of the timeline, in one canvas, however many clips there are. `look`: only its picture matters here. */
export const Film = memo(function Film({ project, parts, look, mode, player, frame: { view, goal, shape, segments, progress }, width, low }: {
  project: VideoProject; parts: Span[]; look: Look; mode: PlayerMode; player: () => Player | null;
} & FilmProps) {
  const { t } = useTranslation("recorder");
  const reduce = useReducedMotionPreference();
  const [revision, redraw] = useReducer((n: number) => n + 1, 0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const thumbnails = useRef<Thumbnails | null>(null);
  useEffect(() => {
    if (mode === "opening") return;
    let next = 0;
    // The pictures come faster than the screen is drawn.
    const made = thumbnails.current = new Thumbnails(project, mode === "source", () => player()?.busy ?? false,
      () => { next ||= requestAnimationFrame(() => { next = 0; redraw(); }); });
    redraw();
    return () => { cancelAnimationFrame(next); made.close(); thumbnails.current = null; };
  }, [project, mode, player]);

  const { width: across, height: down } = outputSize(look, project);
  const least = Math.max(NARROW, Math.min(TILE, TILE * across / down));
  const step = 2 ** Math.ceil(Math.log2(Math.max(1, goal.size / Math.max(1, width) * least)));
  useEffect(() => {
    if (!width || !thumbnails.current) return;
    const timer = setTimeout(() => {
      const wanted = new Set<number>();
      let at = 0;
      for (const part of parts) {
        const from = Math.max(0, goal.start - at), to = Math.min(length(part), goal.start + goal.size - at);
        if (from < to) for (let tile = Math.floor((part.start + from) / step); tile * step < part.start + to; tile++) wanted.add(frameOf(project, tile, step));
        at += length(part);
      }
      thumbnails.current?.want(Array.from(wanted));
    }, 60);
    return () => clearTimeout(timer);
  }, [project, parts, goal, step, width, mode]);

  useLayoutEffect(() => {
    const element = canvas.current!, store = thumbnails.current;
    const height = element.clientHeight, dense = window.devicePixelRatio || 1;
    if (!width || !height) return;
    const [w, h] = [Math.round(width * dense), Math.round(height * dense)];
    if (element.width !== w) element.width = w;
    if (element.height !== h) element.height = h;
    const context = element.getContext("2d")!;
    context.clearRect(0, 0, w, h);
    if (!store) return;
    const scale = w / view.size, now = performance.now();
    let moving = false;
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i], part = share(segment, progress);
      const left = (shape.offsets[i] - view.start) * scale, right = left + length(segment) * part * scale;
      if (part <= 0 || right < 0 || left > w || right - left < 0.1) continue;
      const first = Math.floor(Math.max(segment.start, segment.start - left / scale / part) / step);
      for (let tile = first; tile * step < segment.end; tile++) {
        const x = left + (tile * step - segment.start) * part * scale, size = step * part * scale;
        if (x > w) break;
        const found = store.get(frameOf(project, tile, step), step * 2, look);
        if (!found) continue;
        const { picture, born } = found;
        // Covers the tile, from the middle; the clip shows its own part of that.
        const a = Math.max(left, x, 0), b = Math.min(right, x + size, w);
        if (a >= b) continue;
        const zoom = Math.max(size / picture.width, h / picture.height);
        const age = reduce ? 1 : Math.min(1, (now - born) / FADE_MS);
        if (age < 1) moving = true;
        context.globalAlpha = age;
        const overlap = Math.min(b + 0.7, right, w);
        context.drawImage(picture, (picture.width - size / zoom) / 2 + (a - x) / zoom, (picture.height - h / zoom) / 2, (overlap - a) / zoom, h / zoom, a, 0, overlap - a, h);
      }
    }
    context.globalAlpha = 1;
    if (!moving) return;
    const next = requestAnimationFrame(redraw);
    return () => cancelAnimationFrame(next);
  }, [project, look, view, shape, segments, progress, step, width, low, revision, reduce]);

  // What is under the pointer, without moving the playhead there. Pressed, the picture above shows it.
  const [pointed, setPointed] = useState<{ x: number; top: number; at: number } | null>(null);
  const card = useRef<HTMLCanvasElement>(null);
  const now = useRef({ parts, view });
  now.current = { parts, view };
  useEffect(() => {
    const line = canvas.current!.closest<HTMLElement>("#media-timeline");
    if (!line) return;
    const leave = () => setPointed(null);
    const move = (event: globalThis.PointerEvent) => {
      if (event.pointerType === "touch" || event.buttons) { leave(); return; }
      const box = line.getBoundingClientRect(), { parts, view } = now.current;
      const at = snap(parts, project.frames, Math.round(view.start + Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * view.size));
      setPointed({ x: event.clientX, top: box.top, at });
    };
    line.addEventListener("pointermove", move);
    line.addEventListener("pointerdown", leave);
    line.addEventListener("pointerleave", leave);
    window.addEventListener("scroll", leave, true);
    return () => {
      line.removeEventListener("pointermove", move);
      line.removeEventListener("pointerdown", leave);
      line.removeEventListener("pointerleave", leave);
      window.removeEventListener("scroll", leave, true);
    };
  }, [project]);
  const frame = pointed && project.frames[Math.min(lowerBound(project.frames, sourceAt(parts, pointed.at)), project.frames.length - 2)];
  useEffect(() => {
    if (frame === null) return;
    const timer = setTimeout(() => thumbnails.current?.peek(frame), 30);
    return () => clearTimeout(timer);
  }, [frame]);
  useLayoutEffect(() => {
    const element = card.current, found = frame !== null && thumbnails.current?.get(frame, step * 2, look);
    if (!element || !found) return;
    const { picture } = found;
    if (element.width !== picture.width) element.width = picture.width;
    if (element.height !== picture.height) element.height = picture.height;
    element.getContext("2d")!.drawImage(picture, 0, 0);
  }, [frame, revision, look, step]);

  const marks = useMemo(() => {
    const result: number[] = [];
    for (const p of parts) {
      for (let i = lowerBound(project.keys, p.start); i < project.keys.length && project.keys[i] < p.end; i++) {
        const x = (shape.at(project.keys[i]) - view.start) / view.size;
        if (x >= 0 && x <= 1 && (!result.length || x - result[result.length - 1] > 0.006)) result.push(x);
      }
    }
    return result;
  }, [view, shape, project, parts]);
  return <div className="pointer-events-none absolute inset-0 select-none">
    <canvas ref={canvas} data-testid="trim-film" aria-hidden className="absolute inset-x-0 top-0 h-[calc(100%-1.25rem)] w-full bg-muted" />
    {marks.map(mark => <i key={mark} title={t("trim.keys")} className={"absolute bottom-1.5 -translate-x-1/2 bg-[var(--tool-media)] " + (marks.length * 14 > width ? "h-1.5 w-px opacity-55" : "size-1.5 rotate-45")} style={{ left: mark * 100 + "%" }} />)}
    {pointed && createPortal(<div data-testid="trim-hover" className="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-full overflow-hidden rounded-lg border bg-card p-1 shadow-md"
      style={{ left: Math.min(window.innerWidth - 96, Math.max(96, pointed.x)), top: pointed.top - 26 }}>
      <canvas ref={card} className="block h-[90px] max-w-[176px] rounded-sm bg-black object-contain" />
      <span className="block pt-0.5 text-center font-mono text-[11px] tabular-nums text-muted-foreground">{formatTime(pointed.at)}</span>
    </div>, document.body)}
  </div>;
});
