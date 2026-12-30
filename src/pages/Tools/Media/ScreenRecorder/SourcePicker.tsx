import { useTranslation } from "react-i18next";
import { AppWindow, Check, Crop, LoaderCircle, Monitor, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Region, ScreenSource } from "@/screen-recorder/contract";
import { CAPTURE_MODES, type CaptureMode } from "@/store/tools/media/useScreenRecorderPreferences";
import { ToolRadioButtonGroup } from "../../_shared/ui/ToolRadioButtonGroup";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";
import { MODE_LABELS } from "./labels";

/** What is recorded: the kind first, then one of the screens or windows there are now, and for a region its frame. */
export function SourcePicker({ mode, setMode, sources, loading, chosen, choose, region, framing, frame, refresh, disabled }: {
  mode: CaptureMode; setMode: (mode: CaptureMode) => void;
  /** Null until they were read. */
  sources: ScreenSource[] | null; loading: boolean; chosen: ScreenSource | null; choose: (source: ScreenSource) => void;
  region: Region | null; framing: boolean; frame: () => void; refresh: () => void; disabled: boolean;
}) {
  const { t } = useTranslation("screen");
  // As it is recorded: H.264 takes even sizes only.
  const even = (value: number) => Math.floor(value / 2 + 1e-6) * 2;
  const size = region && chosen?.size ? `${even(region.width * chosen.size.width)} × ${even(region.height * chosen.size.height)}` : null;
  return <div className="flex flex-col gap-3" data-testid="screen-sources" data-loading={loading || undefined}>
    <div className="flex items-center gap-2">
      <ToolRadioButtonGroup value={mode} ariaLabel={t("source.label")} disabled={disabled} className="flex-1" onValueChange={setMode}
        options={CAPTURE_MODES.map(value => ({ value, label: t(MODE_LABELS[value]), testId: "screen-mode-" + value }))} />
      <StudioIconButton data-testid="screen-refresh" label={t("source.refresh")} disabled={disabled || loading} onClick={refresh}>
        <RefreshCw className={cn(loading && "animate-spin motion-reduce:animate-none")} />
      </StudioIconButton>
    </div>
    {sources?.length === 0 ? <p className="py-6 text-center text-xs text-muted-foreground">{t(mode === "window" ? "source.no_windows" : "source.no_screens")}</p> : null}
    <div role="radiogroup" aria-label={t("source.label")} className="-m-1 grid max-h-[264px] grid-cols-2 gap-2 overflow-y-auto p-1 sm:grid-cols-3">
      {sources?.map(source => {
        const active = source.id === chosen?.id;
        const Icon = source.kind === "screen" ? Monitor : AppWindow;
        return <button key={source.id} type="button" role="radio" aria-checked={active} disabled={disabled} title={source.name} data-testid="screen-source" onClick={() => choose(source)}
          className={cn("group flex min-w-0 flex-col gap-1.5 rounded-smooth-lg border p-1.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
            active ? "border-[var(--tool-media)] bg-[color-mix(in_oklab,var(--tool-media)_9%,transparent)]" : "hover:bg-muted/60")}>
          <span className="relative flex aspect-[16/10] w-full items-center justify-center overflow-hidden rounded-smooth-md bg-muted">
            {source.thumbnail ? <img src={source.thumbnail} alt="" draggable={false} className="size-full object-contain" /> : <Icon aria-hidden className="size-6 text-muted-foreground/60" />}
            {active && region && source.size && <Frame region={region} size={source.size} />}
            {active && <span className="absolute right-1 top-1 flex size-4 items-center justify-center rounded-full bg-[var(--tool-media)] text-white"><Check aria-hidden className="size-3" /></span>}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 px-0.5 text-xs">{source.icon ? <img src={source.icon} alt="" draggable={false} className="size-3.5 shrink-0" /> : <Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />}<span className="truncate">{source.name}</span></span>
        </button>;
      })}
    </div>
    {mode === "region" && <div className="flex flex-wrap items-center justify-between gap-2 rounded-smooth-lg border bg-muted/30 py-1.5 pl-3 pr-1.5 text-xs">
      <span data-testid="screen-region" className="tabular-nums text-muted-foreground">{size ? t("source.region_size", { size }) : t("source.region_none")}</span>
      <Button type="button" size="sm" variant="outline" data-testid="screen-frame" disabled={disabled || framing || !chosen} onClick={frame}>
        {framing ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <Crop />}{t(region ? "source.region_again" : "source.region_pick")}
      </Button>
    </div>}
  </div>;
}

/** Where the frame lies on the small picture, which keeps the shape of the screen inside a box of 16:10. */
function Frame({ region, size }: { region: Region; size: { width: number; height: number } }) {
  const shape = size.width / size.height, box = 16 / 10;
  const [wide, tall] = shape > box ? [1, box / shape] : [shape / box, 1];
  const percent = (value: number) => `${value * 100}%`;
  return <span aria-hidden data-testid="screen-region-frame" className="pointer-events-none absolute rounded-[2px] border-[1.5px] border-[var(--tool-media)] shadow-[0_0_0_999px_rgb(0_0_0/0.28)]"
    style={{ left: percent((1 - wide) / 2 + region.x * wide), top: percent((1 - tall) / 2 + region.y * tall), width: percent(region.width * wide), height: percent(region.height * tall) }} />;
}
