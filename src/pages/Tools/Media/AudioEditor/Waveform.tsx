import { type ReactNode, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { ZoomIn, ZoomOut } from "lucide-react";
import type { Draft } from "@/audio-editor/contract";
import { BLOCK, duration, formatTime, length, RATE, slice, timeline, type Edit, type Span } from "@/audio-editor/timeline";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";

const step = RATE / 100;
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

function Bars({ draft, view, paused, role }: { role?: "system" | "input"; draft: Draft; view: Span; paused: boolean }) {
  const { t } = useTranslation("recorder");
  const cache = useRef(new Map<number, ReturnType<typeof levels>>());
  const [revision, setRevision] = useState(0);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const { id, track, edit: { parts } } = draft;
  const visible = useMemo(() => slice(parts, view.start, view.end), [parts, view.start, view.end]);
  const blocks = useMemo(() => {
    const ids = new Set<number>();
    for (const part of visible) for (let b = Math.floor(part.start / BLOCK); b * BLOCK < part.end; b++) ids.add(b);
    return Array.from(ids);
  }, [visible]);
  useEffect(() => {
    if (paused) return;
    let live = true;
    setFailed(false);
    async function build() {
      for (const block of blocks) {
        if (cache.current.has(block)) continue;
        const peaks = await window.audioEditor!.peaks({ id, track, block, role });
        if (!live) return;
        cache.current.set(block, levels(peaks));
        setRevision(n => n + 1);
      }
    }
    void build().catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [id, track, blocks, paused, retry, role]);
  const path = useMemo(() => {
    const width = length(view);
    const frameWidth = width / 480;
    let d = "";
    for (const part of timeline(visible)) {
      const level = Math.min(3, Math.max(0, Math.floor(Math.log10(frameWidth / step))));
      const unit = step * 10 ** level;
      for (let x = Math.floor(part.start / frameWidth); x * frameWidth < part.end; x++) {
        const from = part.source.start + Math.max(0, Math.floor(x * frameWidth) - part.start);
        const to = Math.min(part.source.end, part.source.start + Math.ceil((x + 1) * frameWidth) - part.start);
        let peak = -1;
        for (let i = Math.floor(from / unit) * unit; i < to; i += unit) {
          peak = Math.max(peak, cache.current.get(Math.floor(i / BLOCK))?.[level][Math.floor(i % BLOCK / unit)] ?? -1);
        }
        if (peak < 0) continue;
        const h = Math.max(1, Math.round(Math.sqrt(peak) * 55));
        d += "M" + (x * 3 + 1) + " " + (60 - h) + "v" + h * 2;
      }
    }
    return d;
  }, [visible, revision, view]);
  const loaded = blocks.filter(block => cache.current.has(block)).length;
  return <>
    <svg aria-hidden data-testid="editor-wave" className={role === "input" ? "absolute inset-0 size-full text-sky-600 dark:text-sky-400" : "absolute inset-0 size-full text-[var(--tool-media)]"} viewBox="0 0 1440 120" preserveAspectRatio="none">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
    {failed ? <button className="absolute right-2 top-1 z-20 rounded bg-card px-2 py-1 text-xs text-destructive" onPointerDown={e => e.stopPropagation()} onClick={() => setRetry(retry + 1)}>{t("editor.retry")}</button>
      : loaded < blocks.length && <span className="absolute right-2 top-1 text-[11px] text-muted-foreground">{t("editor.loading")} {loaded}/{blocks.length}</span>}
  </>;
}

export function Waveform({ draft, cursor, change, paused, stop, film, stepFrame }: {
  film?: (view: Span) => ReactNode;
  stepFrame?: (value: number, delta: number) => number;
  draft: Draft; cursor: number; change: (edit: Edit) => void; paused: boolean; stop: () => void;
}) {
  const { t } = useTranslation("recorder");
  const { edit } = draft;
  const total = duration(edit.parts);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState(0);
  const drag = useRef<{ anchor: number; x: number; handle: boolean } | null>(null);
  const size = Math.min(total, Math.max(RATE, Math.round(total / zoom)));
  const start = Math.min(offset, total - size);
  const view = useMemo(() => ({ start, end: start + size }), [start, size]);
  const lastCursor = useRef(cursor);
  useEffect(() => {
    // Manual scrolling must leave the view alone until the cursor next moves.
    if (lastCursor.current !== cursor && (cursor < start || cursor > start + size)) setOffset(Math.max(0, cursor - Math.floor(size / 2)));
    lastCursor.current = cursor;
  }, [cursor, start, size]);
  const position = (value: number) => ((value - start) / size * 100) + "%";
  const frameAt = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return start + Math.round(Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) * size);
  };
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    stop();
    const handle = (e.target as HTMLElement).dataset.handle;
    const anchor = handle === "start" ? edit.selection.end : handle === "end" ? edit.selection.start : frameAt(e);
    drag.current = { anchor, x: e.clientX, handle: !!handle };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    if (!handle) change({ ...edit, cursor: anchor });
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const { anchor, x, handle } = drag.current;
    if (!handle && Math.abs(e.clientX - x) < 2) return;
    const frame = frameAt(e);
    change({ ...edit, cursor: frame, selection: { start: Math.min(anchor, frame), end: Math.max(anchor, frame) } });
  }
  function scale(next: number) {
    const center = cursor >= start && cursor <= view.end ? cursor : start + size / 2;
    setZoom(next);
    setOffset(Math.max(0, Math.round(center - total / next / 2)));
  }
  const ticks = size < RATE * 10 ? 4 : 6;
  return <div className="min-w-0 flex-1">
    <div className="mb-1 flex items-center justify-between gap-2">
      <div className="flex min-w-0 gap-1 font-mono text-xs tabular-nums">
        <span data-testid="editor-cursor">{formatTime(cursor)}</span><span className="text-muted-foreground">/</span>
        <span data-testid="editor-duration">{formatTime(total)}</span>
      </div>
      <div className="flex items-center gap-1">
        <StudioIconButton label={t("editor.zoomOut")} disabled={zoom === 1} onClick={() => scale(Math.max(1, zoom / 2))}><ZoomOut /></StudioIconButton>
        <button type="button" className="min-w-10 text-xs tabular-nums" onClick={() => scale(1)}>{zoom}×</button>
        <StudioIconButton label={t("editor.zoomIn")} disabled={size <= RATE} onClick={() => scale(zoom * 2)}><ZoomIn /></StudioIconButton>
      </div>
    </div>
    <div className="flex justify-between pb-1 font-mono text-[10px] text-muted-foreground">
      {Array.from({ length: ticks + 1 }, (_, i) => <span key={i}>{formatTime(start + i * size / ticks).slice(0, size < RATE * 10 ? -2 : -4)}</span>)}
    </div>
    <div role="slider" tabIndex={0} data-testid="editor-timeline" aria-label={t("editor.seek")} aria-valuemin={0} aria-valuemax={total} aria-valuenow={cursor} aria-valuetext={formatTime(cursor)}
      className="relative h-36 cursor-crosshair touch-none select-none overflow-hidden rounded-lg border bg-muted/35 outline-offset-2 focus-visible:outline-ring"
      onPointerDown={begin} onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}
      onKeyDown={e => {
        const step = e.shiftKey ? RATE : RATE / 100;
        const at = e.key === "ArrowLeft" ? (stepFrame ? stepFrame(cursor, -1) : cursor - step) :
          e.key === "ArrowRight" ? (stepFrame ? stepFrame(cursor, 1) : cursor + step) : e.key === "Home" ? 0 : e.key === "End" ? total : null;
        if (at !== null) {
          e.preventDefault();
          stop();
          const next = Math.max(0, Math.min(total, at));
          change({ ...edit, cursor: next });
          if (next < start || next > view.end) setOffset(Math.max(0, next - Math.floor(size / 2)));
        }
      }}>
      <div className="absolute inset-x-0 top-1/2 border-t" />
      {film ? film(view) : edit.stems ? (["system", "input"] as const).map(role => {
        const stem = edit.stems![role];
        return <div key={role} className="relative h-1/2" style={{ opacity: stem.muted || !stem.gain ? 0.3 : 1 }}>
          <Bars draft={draft} view={view} paused={paused} role={role} />
          {timeline(edit.parts).flatMap(part => stem.silence.map(mute => {
            const a = Math.max(mute.start, part.source.start), b = Math.min(mute.end, part.source.end);
            return b > a ? <div key={a} className="absolute inset-y-0 border-x bg-card/85" style={{ left: position(part.start + a - part.source.start), width: ((b - a) / size * 100) + "%" }} /> : null;
          }))}
          <span className="absolute left-1 top-1 rounded bg-card/90 px-1 text-[10px]">{role === "input" ? t("input.source") : t("input.system")}</span>
        </div>;
      }) : <Bars draft={draft} view={view} paused={paused} />}
      {timeline(edit.parts).slice(1).map(p => <i key={p.start} style={{ left: position(p.start) }} className="absolute inset-y-0 border-l-2 border-dashed border-foreground/60" />)}
      {length(edit.selection) > 0 && <>
        <div className="absolute inset-y-0 bg-[color-mix(in_oklab,var(--tool-media)_19%,transparent)]" style={{ left: position(edit.selection.start), width: (length(edit.selection) / size * 100) + "%" }} />
        {(["start", "end"] as const).map(side => <div key={side} data-handle={side} className="absolute inset-y-0 w-4 -translate-x-1/2 cursor-ew-resize before:absolute before:inset-y-0 before:left-1/2 before:border-l-2 before:border-[var(--tool-media)]"
          style={{ left: position(edit.selection[side]) }}>
          <i className={"pointer-events-none absolute left-1 w-2 rounded-full bg-[var(--tool-media)] " + (side === "start" ? "top-0 h-5" : "bottom-0 h-5")} />
        </div>)}
      </>}
      <i className="pointer-events-none absolute inset-y-0 w-px bg-foreground before:absolute before:left-1/2 before:-translate-x-1/2 before:border-x-[5px] before:border-t-[7px] before:border-x-transparent before:border-t-foreground" style={{ left: position(cursor) }} />
    </div>
    {size < total && <input type="range" className="mt-1 h-3 w-full accent-[var(--tool-media)]" aria-label={t("editor.scroll")} min={0} max={total - size} value={start} onChange={e => setOffset(+e.target.value)} />}
    {edit.parts.length > 1 && <div className="mt-2 flex gap-1 overflow-x-auto">
      {timeline(edit.parts).map((part, i) => <button type="button" data-testid="editor-clip" key={part.start} className="shrink-0 rounded-md border px-2 py-1 text-xs hover:bg-muted aria-pressed:bg-muted"
        aria-pressed={edit.selection.start === part.start && edit.selection.end === part.end}
        onClick={() => { stop(); change({ ...edit, selection: { start: part.start, end: part.end }, cursor: part.start }); }}>
        {i + 1} · {formatTime(length(part))}
      </button>)}
    </div>}
  </div>;
}
