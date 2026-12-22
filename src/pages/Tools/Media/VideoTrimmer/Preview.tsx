import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion } from "motion/react";
import { LoaderCircle, Play } from "lucide-react";
import type { VideoDraft, VideoProject } from "@/media-editing/contract";
import { lowerBound, nearest, snap, sourceAt } from "@/media-editing/timeline";
import { cut, duration, formatTime, length, RATE, timeline, type Edit, type Span } from "@/audio-editor/timeline";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";
import { showToast } from "@/utils/toast";
import { isPlain, type Crop, type Look } from "@/media-editing/look";
import { Stage } from "./Stage";
import type { FilmProps } from "../AudioEditor/Waveform";
import { FADE } from "../_shared/controls";

const CHUNK = 8 * RATE;
/** Played fast, a piece is over sooner than the next is made. */
const LONG_CHUNK = 11 * RATE;
const TILES = 8;

function sourceFrame(project: VideoProject, parts: Span[], time: number) {
  const value = sourceAt(parts, time === duration(parts) ? snap(parts, project.frames, time, -1) : time);
  const frames = project.frames;
  return frames[Math.min(lowerBound(frames, value), frames.length - 2)];
}

/** A piece of a picture tile, tied to the source it covers, so it stays with its scene through cuts and zooms. */
interface Piece { key: string; url: string; start: number; frames: number; /** The whole tile, and how far into it this piece begins. */ tile: number; skip: number }

/** `look`: only its picture matters here. */
export const Film = memo(function Film({ project, parts, look, frame: { view, goal, shape }, width }: { project: VideoProject; parts: Span[]; look: Look } & FilmProps) {
  const { t } = useTranslation("recorder");
  const reduce = useReducedMotionPreference();
  const [layers, setLayers] = useState<{ id: number; pieces: Piece[] }[]>([]);
  const ids = useRef(0);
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
  useEffect(() => {
    let live = true;
    let settle: number;
    const timer = setTimeout(async () => {
      const id = ++ids.current;
      const tile = goal.size / TILES;
      const clips = timeline(parts);
      const pieces: Piece[] = [];
      for (let i = 0; i < TILES; i++) {
        const from = goal.start + i * tile, to = from + tile;
        const url = await window.videoTrimmer!.frame({ id: project.id, at: sourceFrame(project, parts, snap(parts, project.frames, from + tile / 2)), small: true, look: isPlain(look) ? undefined : look }).catch(() => "");
        if (!live) return;
        if (!url) continue;
        for (const clip of clips) {
          const a = Math.max(from, clip.start), b = Math.min(to, clip.end);
          if (a < b) pieces.push({ key: i + "-" + clip.start, url, start: clip.source.start + a - clip.start, frames: b - a, tile, skip: a - from });
        }
        const next = pieces.slice();
        // The pictures of the view before stay underneath until these cover them.
        setLayers(previous => [...previous.filter(layer => layer.id !== id).slice(-1), { id, pieces: next }]);
      }
      settle = window.setTimeout(() => setLayers(previous => previous.filter(layer => layer.id === id)), 260);
    }, 140);
    return () => { live = false; clearTimeout(timer); clearTimeout(settle); };
  }, [project, parts, goal, look]);
  return <div className="pointer-events-none absolute inset-0 select-none">
    <div className="absolute inset-x-0 top-0 bottom-5 overflow-hidden bg-muted">
      {layers.map(layer => layer.pieces.map(piece => {
        const left = (shape.at(piece.start) - view.start) / view.size * width;
        const right = (shape.at(piece.start + piece.frames) - view.start) / view.size * width;
        if (right - left < 0.5 || right < 0 || left > width) return null;
        const scale = (right - left) / piece.frames;
        return <motion.div key={layer.id + "/" + piece.key} className="absolute inset-y-0 overflow-hidden" style={{ left, width: right - left + 0.5 }}
          initial={{ opacity: reduce ? 1 : 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.22 }}>
          <img src={piece.url} alt="" draggable={false} className="absolute inset-y-0 h-full max-w-none object-cover" style={{ left: -piece.skip * scale, width: piece.tile * scale }} />
        </motion.div>;
      }))}
    </div>
    {marks.map(mark => <i key={mark} title={t("trim.keys")} className="absolute bottom-1.5 size-1.5 -translate-x-1/2 rotate-45 bg-[var(--tool-media)]" style={{ left: mark * 100 + "%" }} />)}
  </div>;
});

interface Chunk { start: number; end: number; url: string }

export function usePreview(project: VideoProject, draft: VideoDraft, recording: boolean) {
  const { t } = useTranslation("recorder");
  const [chunk, setChunk] = useState<Chunk | null>(null);
  const [still, setStill] = useState("");
  const [position, setPosition] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  /** The video has a picture of its own; until then the still stays in front of nothing. */
  const [showing, setShowing] = useState(false);
  const active = useRef(0);
  const last = useRef(0);
  /** Another edit than the one on the page may be heard: a proposed cut, `gap` being what it would take out. */
  const heard = useRef<{ edit: Edit; gap: Span | null }>({ edit: draft.edit, gap: null });
  const video = useRef<HTMLVideoElement>(null);
  /** The piece after the one that plays, made while it does, so the two run into each other. */
  const ahead = useRef<{ start: number; piece: Promise<Chunk | "recording"> } | null>(null);
  const urls = useRef(new Set<string>());
  const { edit, look } = draft;
  // The pitch stays; the browser sees to that.
  useEffect(() => { if (video.current) video.current.playbackRate = look.speed / 100; }, [look.speed, chunk]);
  const total = duration(edit.parts);
  const source = sourceFrame(project, edit.parts, edit.cursor);
  const release = useCallback(() => {
    active.current++;
    ahead.current = null;
    void window.videoTrimmer!.stopPreview().catch(() => undefined);
    urls.current.forEach(url => URL.revokeObjectURL(url));
    urls.current.clear();
  }, []);
  const stop = useCallback(() => {
    release();
    setPosition(null);
    setChunk(null);
    setShowing(false);
    setLoading(false);
  }, [release]);
  useEffect(() => release, [release]);
  useEffect(() => { if (recording) stop(); }, [recording, stop]);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      window.videoTrimmer!.frame({ id: project.id, at: source, small: false }).then(frame => {
        if (live) setStill(frame);
      }).catch(() => { if (live) setStill(""); });
    }, 75);
    return () => { live = false; clearTimeout(timer); };
  }, [project.id, source]);
  // The video reports its time four times a second; the playhead follows every frame instead.
  useEffect(() => {
    if (!chunk) return;
    let next: number;
    const follow = () => {
      const element = video.current;
      if (element && !element.paused) {
        const at = Math.min(last.current, chunk.start + Math.round(element.currentTime * RATE)), { gap } = heard.current;
        setPosition(gap && at >= gap.start ? at + length(gap) : at);
      }
      next = requestAnimationFrame(follow);
    };
    next = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(next);
  }, [chunk]);

  async function make(start: number): Promise<Chunk | "recording"> {
    const generation = active.current;
    const end = Math.min(last.current, snap(heard.current.edit.parts, project.frames, start + (look.speed > 200 ? LONG_CHUNK : CHUNK)));
    if (end <= start) throw new Error();
    const bytes = await window.videoTrimmer!.preview({ ...draft, edit: heard.current.edit, start, end });
    if (bytes === "recording") return bytes;
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "video/mp4" }));
    if (generation === active.current) urls.current.add(url); else URL.revokeObjectURL(url);
    return { start, end, url };
  }
  async function run(start: number) {
    const generation = active.current;
    setLoading(true);
    try {
      const piece = await (ahead.current?.start === start ? ahead.current.piece : make(start));
      if (generation !== active.current) return;
      if (piece === "recording") { stop(); showToast(t("editor.recording"), "error"); return; }
      setChunk(piece);
      setLoading(false);
      if (piece.end < last.current) {
        const following = make(piece.end);
        following.catch(() => undefined);
        ahead.current = { start: piece.end, piece: following };
      }
    } catch {
      if (generation === active.current) { stop(); showToast(t("trim.previewError"), "error"); }
    }
  }
  /** `gap`: plays across it as if it were cut out. */
  async function play(range?: Span, gap?: Span) {
    if (recording || !project.exact) return;
    release();
    const proposed = gap && cut({ ...edit, selection: gap }, "delete");
    heard.current = { edit: proposed || edit, gap: proposed ? gap : null };
    const first = range?.start ?? (edit.cursor === total ? 0 : edit.cursor);
    last.current = range?.end ?? total;
    setChunk(null);
    setShowing(false);
    setPosition(first);
    await run(first);
  }
  const cursor = position ?? edit.cursor;
  const playing = position !== null;
  const media = (toggle: () => void, disabled: boolean, crop: { on: boolean; ratio: number | null; change: (crop: Crop | null, done: boolean) => void; done: () => void }) => <div className="group/preview relative flex aspect-video max-h-[460px] w-full min-w-0 items-center justify-center overflow-hidden rounded-lg bg-black">
    <Stage picture={project} look={look} cropping={crop.on} ratio={crop.ratio} onCrop={crop.change} onDone={crop.done}>
    {still && <img data-testid="trim-frame" src={still} alt={t("trim.frame")} draggable={false} className="absolute inset-0 size-full" />}
    {chunk && <video ref={video} data-testid="trim-video" autoPlay playsInline src={chunk.url} className={"absolute inset-0 size-full object-fill " + (showing ? "bg-black" : "opacity-0")}
      onPlaying={() => setShowing(true)}
      onEnded={() => { if (chunk.end < last.current) void run(chunk.end); else stop(); }}
      onError={() => { stop(); showToast(t("trim.previewError"), "error"); }} />}
    </Stage>
    {/* The buttons under the picture do the same and are the ones a keyboard reaches. */}
    {!crop.on && <button type="button" tabIndex={-1} aria-hidden disabled={disabled} onClick={toggle} className="absolute inset-0 flex items-center justify-center">
      <AnimatePresence initial={false}>
        {!playing && !disabled && <motion.span key="play" initial={{ opacity: 0, scale: 0.85 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 1.15 }} transition={FADE}>
          <span className="flex size-12 items-center justify-center rounded-full bg-black/50 text-white opacity-0 backdrop-blur-sm transition-[opacity,transform] duration-200 group-hover/preview:opacity-100 group-hover/preview:scale-100 group-active/preview:scale-95">
            <Play className="ml-0.5 size-5 fill-current" />
          </span>
        </motion.span>}
        {loading && <motion.span key="loading" className="absolute rounded-full bg-black/55 p-2.5 text-white" initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { ...FADE, delay: 0.25 } }} exit={{ opacity: 0, transition: { duration: 0.1 } }}>
          <LoaderCircle className="size-5 animate-spin motion-reduce:animate-none" />
        </motion.span>}
      </AnimatePresence>
    </button>}
    <span className={"pointer-events-none absolute bottom-2 left-2 rounded bg-black/65 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-white transition-opacity duration-150 " + (crop.on ? "opacity-0" : "")}>{t("trim.source")} {formatTime(position === null ? source : nearest(project.frames, sourceAt(edit.parts, cursor)))}</span>
  </div>;
  return { cursor, media, playing, play, stop };
}
