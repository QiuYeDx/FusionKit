import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronsLeftRight, LoaderCircle } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { CompressionTrial, ItemSummary } from "@/media-converter/contract";
import { mediaUrl } from "@/media-editing/media-url";
import { cn } from "@/lib/utils";
import { ToolRadioButtonGroup } from "../../_shared/ui/ToolRadioButtonGroup";
import { MediaSlider } from "../_shared/controls";
import { formatBytes } from "./format";

const primary = (item: ItemSummary) => item.media?.video.find(stream => stream.index === item.media?.primaryVideoIndex);
/**
 * One finished video whose picture was encoded again. A copied one is the same, and one in HDR would
 * differ by the way it is shown here, not by its quality.
 */
export function comparable(item: ItemSummary) {
  if (item.state.status !== "succeeded" || item.result?.outputs.length !== 1 || !item.job || !item.media?.durationUs) return false;
  const video = primary(item);
  return !!video && video.hdr.format === "none" && item.job.plan.outputs[0]?.streams.some(stream => stream.kind === "video" && stream.action === "encode");
}

interface Pair { at: number; source: string; output: string; shape: number }
const clock = (ms: number) => {
  const seconds = ms / 1000;
  return String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + (seconds % 60).toFixed(1).padStart(4, "0");
};
const ZOOMS = ["1", "2", "4"] as const;

/** The same moment of a source and its result, one over the other, with a line to pull across. */
export function CompareDialog({ item, onClose }: { item: ItemSummary | null; onClose: () => void }) {
  const { t } = useTranslation("media");
  // Its content stays while the dialog fades away.
  const kept = useRef(item);
  if (item) kept.current = item;
  const shown = item ?? kept.current;
  return <Dialog open={!!item} onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent data-testid="media-compare" className="gap-3 sm:max-w-[min(64rem,calc(100%-3rem))]">
      <DialogHeader className="gap-1 pr-8">
        <DialogTitle className="truncate text-sm" title={shown?.displayName}>{t("compare.title")} · {shown?.displayName}</DialogTitle>
        <DialogDescription className="text-xs leading-5">{t("compare.description")}</DialogDescription>
      </DialogHeader>
      {shown?.result && <Compared key={shown.id} item={shown} />}
    </DialogContent>
  </Dialog>;
}

export function Compared({ item, sample }: { item: ItemSummary; sample?: CompressionTrial & { requestId: string } }) {
  const { t, i18n } = useTranslation("media");
  const { result } = item;
  const output = result?.outputs[0];
  const length = Math.max(1, (sample?.durationMs ?? Math.floor(item.media!.durationUs! / 1000)) - 100);
  const base = mediaUrl("convert", item.id) + (sample ? "trial/" + sample.requestId : output!.index);
  const [at, setAt] = useState(Math.round(length * 0.3));
  const [held, setHeld] = useState<number | null>(null);
  const [pair, setPair] = useState<Pair | null>(null);
  const [failed, setFailed] = useState(false);
  const [line, setLine] = useState(50);
  const [zoom, setZoom] = useState<(typeof ZOOMS)[number]>("1");
  /** How far the enlarged picture was pulled, in parts of the box. */
  const [move, setMove] = useState({ x: 0, y: 0 });
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ line: boolean; x: number; y: number; from: { x: number; y: number } } | null>(null);
  useEffect(() => {
    let live = true;
    setFailed(false);
    const read = async (side: "source" | "output") => {
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.src = `${base}/${side}/${at}`;
      await image.decode();
      return image;
    };
    // Both or none: half of a comparison misleads.
    Promise.all([read("source"), read("output")]).then(([source, result]) => {
      if (live) setPair({ at, source: source.src, output: result.src, shape: source.naturalWidth / source.naturalHeight });
    }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [base, at]);
  const scale = Number(zoom);
  const inside = (value: number, by = scale) => Math.max(-(by - 1) / 2, Math.min((by - 1) / 2, value));
  function begin(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const line = scale === 1 || !!(event.target as HTMLElement).closest("[data-line]");
    drag.current = { line, x: event.clientX, y: event.clientY, from: move };
    event.currentTarget.setPointerCapture(event.pointerId);
    if (line) pull(event);
  }
  function pull(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    const area = box.current!.getBoundingClientRect();
    if (drag.current.line) setLine(Math.max(0, Math.min(100, (event.clientX - area.left) / area.width * 100)));
    else {
      const { x, y, from } = drag.current;
      setMove({ x: inside(from.x + (event.clientX - x) / area.width), y: inside(from.y + (event.clientY - y) / area.height) });
    }
  }
  function key(event: KeyboardEvent) {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!by) return;
    event.preventDefault();
    setLine(value => Math.max(0, Math.min(100, value + by * (event.shiftKey ? 10 : 2))));
  }
  function jump(value: number) { setHeld(null); setAt(value); }
  const waiting = !failed && pair?.at !== at;
  const picture = { transform: `translate(${move.x * 100}%, ${move.y * 100}%) scale(${scale})`, imageRendering: scale > 2 ? "pixelated" as const : undefined };
  return <>
    <div ref={box} data-testid="media-compare-stage" data-at={pair?.at} className={cn("relative mx-auto max-h-[62vh] w-full touch-none overflow-hidden rounded-lg bg-black select-none", scale > 1 ? "cursor-grab active:cursor-grabbing" : "cursor-ew-resize")}
      style={{ aspectRatio: pair?.shape ?? 16 / 9, maxWidth: `calc(62vh * ${pair?.shape ?? 16 / 9})` }}
      onPointerDown={begin} onPointerMove={pull} onLostPointerCapture={() => { drag.current = null; }}>
      {pair && <>
        <img crossOrigin="anonymous" src={pair.output} alt={t("compare.result")} draggable={false} className="absolute inset-0 size-full" style={picture} />
        <div className="absolute inset-0" style={{ clipPath: `inset(0 ${100 - line}% 0 0)` }}>
          <img crossOrigin="anonymous" src={pair.source} alt={t("compare.source")} draggable={false} className="absolute inset-0 size-full" style={picture} />
        </div>
        <div data-line role="slider" tabIndex={0} aria-label={t("compare.divider")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(line)} data-testid="media-compare-line" onKeyDown={key}
          className="group absolute inset-y-0 w-6 -translate-x-1/2 cursor-ew-resize outline-none" style={{ left: line + "%" }}>
          <i className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_3px_rgb(0_0_0/0.7)]" />
          <span className="absolute left-1/2 top-1/2 flex size-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white text-black shadow-md group-focus-visible:ring-2 group-focus-visible:ring-ring"><ChevronsLeftRight className="size-4" /></span>
        </div>
      </>}
      <span className={cn("pointer-events-none absolute left-2 top-2 rounded bg-black/65 px-1.5 py-0.5 text-[11px] tabular-nums text-white transition-opacity", line < 14 && "opacity-0")}>{t("compare.source")}{!sample && " · " + formatBytes(result!.sourceBytes, i18n.language)}</span>
      <span className={cn("pointer-events-none absolute right-2 top-2 rounded bg-black/65 px-1.5 py-0.5 text-[11px] tabular-nums text-white transition-opacity", line > 86 && "opacity-0")}>{t(sample ? "trial.sample" : "compare.result")} · {formatBytes(sample?.bytes ?? output!.sizeBytes, i18n.language)}</span>
      {waiting && <span role="status" aria-label={t("compare.loading")} className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-black/60 p-1.5 text-white"><LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" /></span>}
      {failed && <p role="alert" className="absolute inset-x-4 bottom-4 rounded-md bg-black/75 px-3 py-2 text-center text-xs text-white">{t("compare.failed")}</p>}
    </div>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
      <span className="w-14 text-right tabular-nums text-foreground">{clock((sample?.startMs ?? 0) + (held ?? at))}</span>
      <MediaSlider data-testid="media-compare-time" aria-label={t("compare.position")} aria-valuetext={clock((sample?.startMs ?? 0) + (held ?? at))} className="min-w-40 flex-1" min={0} max={length} step={100} value={held ?? at}
        onChange={event => setHeld(+event.target.value)} onPointerUp={event => jump(+event.currentTarget.value)} onKeyUp={event => { if (held !== null) jump(+event.currentTarget.value); }}
        onBlur={event => { if (held !== null) jump(+event.target.value); }} onPointerCancel={() => setHeld(null)} />
      <div className="flex items-center gap-2"><span>{t("compare.zoom")}</span>
        <ToolRadioButtonGroup className="w-36" ariaLabel={t("compare.zoom")} value={zoom} onValueChange={value => { setZoom(value); setMove({ x: inside(move.x, +value), y: inside(move.y, +value) }); }}
          options={ZOOMS.map(value => ({ value, label: value + "×", testId: "media-compare-zoom-" + value }))} />
      </div>
    </div>
  </>;
}
