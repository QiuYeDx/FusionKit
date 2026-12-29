import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LoaderCircle, SquareSplitHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { CompressionTrial, CompressSettings, ItemSummary } from "@/media-converter/contract";
import { Compared } from "./CompareDialog";
import { encoderLabel, requestErrorLabel } from "./labels";
import { formatBytes } from "./format";

type Sample = CompressionTrial & { requestId: string };
function discard(requestId: string | null) {
  if (requestId) void window.mediaConverter?.stopTrial({ requestId }).catch(() => undefined);
}

export function Trial({ item, settings, disabled }: { item: ItemSummary; settings: CompressSettings; disabled: boolean }) {
  const { t, i18n } = useTranslation("media");
  const [open, setOpen] = useState(false);
  const [seconds, setSeconds] = useState("0");
  const [running, setRunning] = useState(false);
  const [sample, setSample] = useState<Sample | null>(null);
  const [error, setError] = useState("");
  const request = useRef<string | null>(null);
  useEffect(() => () => { discard(request.current); request.current = null; }, []);
  const video = primary(item);
  const duration = Math.floor(Math.min(item.media?.durationUs ?? 0, video?.durationUs ?? Infinity) / 1000);
  if (video?.hdr.format !== "none" || duration < 1000) return null;
  const max = Math.max(0, (duration - 10000) / 1000);
  const startMs = Math.round(Number(seconds) * 1000);
  const valid = seconds !== "" && Number.isFinite(startMs) && startMs >= 0 && startMs <= max * 1000;
  function close() {
    discard(request.current);
    request.current = null;
    setOpen(false);
    setRunning(false);
  }
  async function begin() {
    if (disabled || request.current || !valid) return;
    const requestId = request.current = crypto.randomUUID();
    setRunning(true); setError("");
    try {
      const answer = await window.mediaConverter?.trial({ itemId: item.id, startMs, requestId, settings });
      if (request.current !== requestId) return;
      if (answer?.ok) setSample({ ...answer.value, requestId });
      else {
        request.current = null;
        setError(answer && answer.error.code !== "encode_failed" ? t(requestErrorLabel(answer.error.code)) : t("trial.failed"));
      }
    } catch {
      if (request.current === requestId) { discard(requestId); request.current = null; setError(t("trial.failed")); }
    } finally { if (request.current === requestId || !request.current) setRunning(false); }
  }
  const bytes = (n: number) => formatBytes(n, i18n.language);
  return <>
    {/* Direct buttons in the shared task row are sized for icons. Keep the translated action at its natural width. */}
    <span className="inline-flex">
      <Button size="xs" variant="ghost" data-testid="trial-open" disabled={disabled} onClick={() => { setSample(null); setError(""); setOpen(true); }}>
        <SquareSplitHorizontal />{t("trial.open")}
      </Button>
    </span>
    <Dialog open={open} onOpenChange={on => { if (!on) close(); }}>
      <DialogContent className={"max-h-[92vh] gap-3 overflow-y-auto " + (sample ? "sm:max-w-[min(64rem,calc(100%-3rem))]" : "sm:max-w-lg")}>
        <DialogHeader className="min-w-0 gap-1 pr-8">
          <DialogTitle className="truncate text-sm">{t("trial.open")} · {item.displayName}</DialogTitle>
          <DialogDescription className="text-xs leading-5">{t(sample ? "trial.estimate" : "trial.description")}</DialogDescription>
        </DialogHeader>
        {sample ? <>
          <div data-testid="trial-result" className="flex flex-wrap gap-x-3 gap-y-1 text-xs tabular-nums">
            <span>{t(encoderLabel(sample.encoder, sample.variant))} · {sample.width} × {sample.height}</span>
            <span>{t("trial.sample")} · {sample.startMs / 1000}–{(sample.startMs + sample.durationMs) / 1000} s · {bytes(sample.bytes)}</span>
            <span>{t("trial.elapsed", { seconds: (sample.elapsedMs / 1000).toFixed(1) })}</span>
            <span>{t("trial.range", { low: bytes(sample.estimate.low), high: bytes(sample.estimate.high) })}</span>
          </div>
          <Compared item={item} sample={sample} />
        </> : <>
          <label className="flex flex-wrap items-center gap-2 text-xs">{t("trial.start", { max })}
            <Input className="h-8 w-28 text-xs" type="number" min={0} step="any" max={max} data-testid="trial-start" value={seconds}
              disabled={running || !max} onChange={e => setSeconds(e.target.value)} />
          </label>
          {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={close}>{t("bulk.cancel")}</Button>
            <Button size="sm" data-testid="trial-encode" disabled={disabled || running || !valid} onClick={() => void begin()}>
              {running && <LoaderCircle className="animate-spin motion-reduce:animate-none" />}
              {t("trial.encode", { seconds: Math.min(10000, duration) / 1000 })}
            </Button>
          </div>
        </>}
      </DialogContent>
    </Dialog>
  </>;
}

function primary(item: ItemSummary) {
  return item.media?.video.find(stream => stream.index === item.media?.primaryVideoIndex);
}
