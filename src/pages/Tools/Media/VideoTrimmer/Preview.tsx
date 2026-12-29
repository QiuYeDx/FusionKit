import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion } from "motion/react";
import { LoaderCircle, Play } from "lucide-react";
import type { VideoDraft, VideoProject } from "@/media-editing/contract";
import { lowerBound, nearest, snap, sourceAt } from "@/media-editing/timeline";
import { reviewCursor } from "@/media-editing/review";
import { cut, duration, fadeAt, formatTime, type Span } from "@/audio-editor/timeline";
import { cn } from "@/lib/utils";
import { showToast } from "@/utils/toast";
import type { Crop } from "@/media-editing/look";
import { Stage } from "./Stage";
import { Player, type PlayerMode } from "./player";
import { FADE } from "../_shared/controls";

function sourceFrame(project: VideoProject, parts: Span[], time: number) {
  const value = sourceAt(parts, time === duration(parts) ? snap(parts, project.frames, time, -1) : time);
  const frames = project.frames;
  return frames[Math.min(lowerBound(frames, value), frames.length - 2)];
}

/** The picture above the timeline: follows the playhead at once, and plays the edit from the file itself. */
export function usePreview(project: VideoProject, draft: VideoDraft, recording: boolean, original: boolean) {
  const { t } = useTranslation("recorder");
  const { edit, look, audio } = draft;
  const [mode, setMode] = useState<PlayerMode>("opening");
  const sourceReview = useRef(false);
  const [reviewFrame, setReviewFrame] = useState<number | null>(null);
  const [position, setPosition] = useState<number | null>(null);
  const [waiting, setWaiting] = useState(false);
  /** ffmpeg's picture of the frame, while the player has none of its own yet. */
  const [still, setStill] = useState("");
  const [shown, setShown] = useState(-1);
  const player = useRef<Player | null>(null);
  // The stage shows its content only once it knows its size, so the player gets a box of its own to live in.
  const [box] = useState(() => {
    const element = document.createElement("div");
    element.className = "absolute inset-0";
    return element;
  });
  const hold = useCallback((parent: HTMLDivElement | null) => { parent?.append(box); }, [box]);
  const total = duration(edit.parts);
  const source = sourceFrame(project, edit.parts, edit.cursor);
  const { denoise } = edit;
  const treatment = denoise ? [denoise.strength, denoise.sample.start, denoise.sample.end].join("/") : null;
  const latest = useRef({ source, audio, look, treatment, parts: edit.parts });
  latest.current = { source, audio, look, treatment, parts: edit.parts };
  const message = useRef(t);
  message.current = t;

  useEffect(() => {
    const made = player.current = new Player(project, box, {
      mode: setMode,
      // The playhead stands on frames, so it moves, and the page redraws, only when the picture does.
      position: at => {
        if (at === null) sourceReview.current = false;
        setReviewFrame(sourceReview.current ? at : null);
        const value = sourceReview.current && at !== null ? reviewCursor(latest.current.parts, at) : at;
        setPosition(value === null ? null : snap(latest.current.parts, project.frames, value));
      },
      waiting: setWaiting, shown: setShown,
      failed: () => showToast(message.current("trim.previewError"), "error"),
    }, latest.current.audio);
    made.setTempo(latest.current.look);
    made.setVolume(latest.current.look.volume / 100);
    made.setTreatment(latest.current.treatment);
    void made.open(latest.current.source);
    return () => { made.close(); player.current = null; };
  }, [project, box]);
  useEffect(() => { player.current?.setTrack(audio); }, [audio]);
  useEffect(() => { player.current?.setTreatment(treatment); }, [treatment]);
  useEffect(() => { player.current?.setOriginal(original); }, [original]);
  useEffect(() => { player.current?.setTempo(look); }, [look]);
  useEffect(() => { player.current?.setVolume(look.volume / 100); }, [look.volume]);
  useEffect(() => { player.current?.show(source); }, [source]);
  const get = useCallback(() => player.current, []);
  const { fadeIn, fadeOut } = edit;
  useEffect(() => { player.current?.setFades(fadeIn || fadeOut ? at => fadeAt({ fadeIn, fadeOut }, total, at) : null); }, [fadeIn, fadeOut, total]);
  const stop = useCallback(() => player.current?.stop(), []);
  useEffect(() => { if (recording) stop(); }, [recording, stop]);
  const slow = mode === "pieces" || mode === "stills";
  useEffect(() => {
    if (!slow || shown === source) return;
    let live = true;
    const timer = setTimeout(() => {
      window.videoTrimmer!.frame({ id: project.id, at: source, small: false }).then(frame => { if (live) setStill(frame); }).catch(() => undefined);
    }, 60);
    return () => { live = false; clearTimeout(timer); };
  }, [slow, project.id, source, shown]);

  const playable = mode === "source" || mode === "pieces";
  /** `gap`: plays across it as if it were cut out. */
  function review(range: Span) {
    const current = player.current;
    if (!current || recording || !playable) return;
    sourceReview.current = true;
    current.play([{ start: 0, end: project.frames[project.frames.length - 1] }], range.start, range.end);
    guardRecording(current);
  }
  function play(range?: Span, gap?: Span, ended?: () => void) {
    const { current } = player;
    if (recording || !playable || !current) return;
    sourceReview.current = false;
    const proposed = gap && cut({ ...edit, selection: gap }, "delete");
    const first = range?.start ?? (edit.cursor === total ? 0 : edit.cursor);
    current.play((proposed || edit).parts, first, range?.end ?? total, proposed ? gap : null, ended);
    guardRecording(current);
  }
  function guardRecording(current: Player) {
    // The page knows of a recording a moment later than the program does.
    void window.videoTrimmer!.capturing().then(on => { if (on) { current.stop(); showToast(t("editor.recording"), "error"); } }).catch(() => undefined);
  }
  const cursor = position ?? edit.cursor;
  const playing = position !== null;
  // Only over the player when it stands somewhere else.
  const covered = slow && !playing && shown !== source && still;
  const ready = shown >= 0 || !!still || playing;
  const media = (toggle: () => void, disabled: boolean, crop: { on: boolean; ratio: number | null; change: (crop: Crop | null, done: boolean) => void; done: () => void }) => <div
    // In a low window the picture gives way, so that the timeline and what can be done with a selection stay in sight.
    className={cn("group/preview relative flex aspect-video w-full min-w-0 items-center justify-center overflow-hidden rounded-lg bg-black transition-[max-height] duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
      crop.on ? "max-h-[460px]" : "max-h-[clamp(220px,calc(100vh-600px),460px)]")}>
    <Stage picture={project} look={look} cropping={crop.on} ratio={crop.ratio} onCrop={crop.change} onDone={crop.done}>
      <div data-testid={ready ? "trim-frame" : undefined} data-shown={shown} data-mode={mode} role="img" aria-label={t("trim.frame")} className={"absolute inset-0 isolate transition-opacity duration-200 " + (ready ? "" : "opacity-0")}>
        <div ref={hold} className="absolute inset-0 isolate bg-black" />
        {/* Only while it plays: a black picture under a resting playhead would look like a fault. */}
        <div data-testid="trim-fade" className={"pointer-events-none absolute inset-0 bg-black" + (playing ? "" : " transition-opacity duration-200")} style={{ opacity: playing && (fadeIn || fadeOut) ? 1 - fadeAt(edit, total, cursor) : 0 }} />
        {covered && <img src={still} alt="" draggable={false} className="absolute inset-0 size-full" />}
      </div>
    </Stage>
    {/* The buttons under the picture do the same and are the ones a keyboard reaches. */}
    {!crop.on && <button type="button" tabIndex={-1} aria-hidden disabled={disabled} onClick={toggle} className="absolute inset-0 flex items-center justify-center">
      <AnimatePresence initial={false}>
        {!playing && !disabled && <motion.span key="play" initial={{ opacity: 0, scale: 0.85 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 1.15 }} transition={FADE}>
          <span className="flex size-12 items-center justify-center rounded-full bg-black/50 text-white opacity-0 backdrop-blur-sm transition-[opacity,transform] duration-200 group-hover/preview:opacity-100 group-hover/preview:scale-100 group-active/preview:scale-95">
            <Play className="ml-0.5 size-5 fill-current" />
          </span>
        </motion.span>}
        {(waiting || mode === "opening") && <motion.span key="loading" className="absolute rounded-full bg-black/55 p-2.5 text-white" initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { ...FADE, delay: 0.25 } }} exit={{ opacity: 0, transition: { duration: 0.1 } }}>
          <LoaderCircle className="size-5 animate-spin motion-reduce:animate-none" />
        </motion.span>}
      </AnimatePresence>
    </button>}
    <span className={"pointer-events-none absolute bottom-2 left-2 rounded bg-black/65 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-white transition-opacity duration-150 " + (crop.on ? "opacity-0" : "")}>{t("trim.source")} {formatTime(reviewFrame ?? (position === null ? source : nearest(project.frames, sourceAt(edit.parts, cursor))))}</span>
  </div>;
  return { cursor, media, playing, playable, mode, play, review, reviewFrame, stop, player: get };
}
