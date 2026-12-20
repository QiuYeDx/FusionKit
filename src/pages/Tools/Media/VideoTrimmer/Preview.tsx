import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { VideoDraft, VideoProject } from "@/media-editing/contract";
import { lowerBound, nearest, snap, sourceAt } from "@/media-editing/timeline";
import { duration, formatTime, length, RATE, timeline, type Span } from "@/audio-editor/timeline";
import { showToast } from "@/utils/toast";

function sourceFrame(project: VideoProject, parts: Span[], time: number) {
  const value = sourceAt(parts, time === duration(parts) ? snap(parts, project.frames, time, -1) : time);
  const frames = project.frames;
  return frames[Math.min(lowerBound(frames, value), frames.length - 2)];
}

export function Film({ project, parts, view }: { project: VideoProject; parts: Span[]; view: Span }) {
  const { t } = useTranslation("recorder");
  const [images, setImages] = useState<string[]>([]);
  const marks = useMemo(() => {
    const result: number[] = [];
    for (const p of timeline(parts)) {
      const start = Math.max(view.start, p.start);
      const end = Math.min(view.end, p.end);
      if (start >= end) continue;
      const delta = p.start - p.source.start;
      for (let i = lowerBound(project.keys, start - delta); i < project.keys.length && project.keys[i] + delta < end; i++) {
        const percent = (project.keys[i] + delta - view.start) / length(view) * 100;
        if (!result.length || percent - result[result.length - 1] > 0.6) result.push(percent);
      }
    }
    return result;
  }, [view, project, parts]);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      const next: string[] = [];
      for (let i = 0; i < 8 && live; i++) {
        const time = snap(parts, project.frames, view.start + length(view) * (i + 0.5) / 8);
        const at = sourceFrame(project, parts, time);
        const url = await window.videoTrimmer!.frame({ id: project.id, at, small: true }).catch(() => "");
        if (!live) return;
        next.push(url);
        setImages(next.slice());
      }
    }, 140);
    return () => { live = false; clearTimeout(timer); };
  }, [project, parts, view]);
  return <div className="pointer-events-none absolute inset-0 select-none">
    <div className="absolute inset-x-0 top-4 bottom-5 grid grid-cols-8 gap-px bg-muted">
      {images.map((url, index) => url && <img key={index} src={url} alt="" className="size-full min-w-0 object-cover" />)}
    </div>
    {marks.map(mark => <i key={mark} title={t("trim.keys")} className="absolute bottom-2 size-1.5 -translate-x-1/2 rotate-45 bg-[var(--tool-media)]" style={{ left: mark + "%" }} />)}
  </div>;
}

export function usePreview(project: VideoProject, draft: VideoDraft, recording: boolean) {
  const { t } = useTranslation("recorder");
  const [url, setUrl] = useState("");
  const [still, setStill] = useState("");
  const [position, setPosition] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const active = useRef(0);
  const start = useRef(0);
  const last = useRef(0);
  const { edit } = draft;
  const total = duration(edit.parts);
  const source = sourceFrame(project, edit.parts, edit.cursor);
  const release = useCallback(() => {
    active.current++;
    void window.videoTrimmer!.stopPreview().catch(() => undefined);
  }, []);
  const stop = useCallback(() => {
    release();
    setPosition(null);
    setUrl("");
    setLoading(false);
  }, [release]);
  useEffect(() => release, [release]);
  useEffect(() => { if (recording) stop(); }, [recording, stop]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      window.videoTrimmer!.frame({ id: project.id, at: source, small: false }).then(frame => {
        if (live) setStill(frame);
      }).catch(() => { if (live) setStill(""); });
    }, 75);
    return () => { live = false; clearTimeout(timer); };
  }, [project.id, source]);

  async function play(range?: Span) {
    if (recording || !project.exact) return;
    const generation = ++active.current;
    const first = range?.start ?? (edit.cursor === total ? 0 : edit.cursor);
    const end = range?.end ?? total;
    last.current = end;
    setLoading(true);
    setPosition(first);
    start.current = first;
    setUrl("");
    try {
      const boundary = Math.min(end, snap(edit.parts, project.frames, first + 8 * RATE));
      if (boundary <= first) throw new Error();
      const bytes = await window.videoTrimmer!.preview({ ...draft, start: first, end: boundary });
      if (generation !== active.current) return;
      if (bytes === "recording") { stop(); showToast(t("editor.recording"), "error"); return; }
      setUrl(URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "video/mp4" })));
      setLoading(false);
    } catch {
      if (generation === active.current) { stop(); showToast(t("trim.previewError"), "error"); }
    }
  }
  const cursor = position ?? edit.cursor;
  const media = <div className="relative flex aspect-video min-w-0 items-center justify-center overflow-hidden rounded-lg bg-black">
    {url ? <video data-testid="trim-video" autoPlay playsInline className="size-full object-contain" src={url}
      onTimeUpdate={e => setPosition(Math.min(last.current, start.current + Math.round(e.currentTarget.currentTime * RATE)))}
      onEnded={() => {
        const next = snap(edit.parts, project.frames, start.current + 8 * RATE);
        if (next < last.current && next > start.current) void play({ start: next, end: last.current });
        else stop();
      }}
      onError={() => { stop(); showToast(t("trim.previewError"), "error"); }} />
      : still && <img data-testid="trim-frame" src={still} alt={t("trim.frame")} className="size-full object-contain" />}
    {loading && <span className="absolute rounded-md bg-black/65 p-2 text-xs text-white">{t("editor.loading")}</span>}
    <span className="absolute bottom-2 left-2 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[11px] text-white">{t("trim.source")} {formatTime(position === null ? source : nearest(project.frames, sourceAt(edit.parts, cursor)))}</span>
  </div>;
  return { cursor, media, playing: position !== null, play, stop };
}
