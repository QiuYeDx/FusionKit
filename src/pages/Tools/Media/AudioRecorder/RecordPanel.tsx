import { useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Circle, Pause, Play, Square, TriangleAlert, Trash2, LoaderCircle } from "lucide-react";
import { SmoothCorners } from "@/components/qiuye-ui/smooth-corners";
import ConfirmDialog from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { CAPTURE_BIT_DEPTH, CAPTURE_CHANNELS, CAPTURE_SAMPLE_RATE, type CaptureSpec, type RecorderSnapshot, type ShortcutAction } from "@/audio-recorder/contract";
import { recorderErrorCodeOf, useRecorderLevel, type RecorderController } from "@/services/audio-recorder/controller";
import { useAudioRecorderPreferences } from "@/store/tools/media/useAudioRecorderPreferences";
import { showToast } from "@/utils/toast";
import { formatAccelerator } from "./accelerator";
import { captureOriginSummary, captureSummary, ERROR_LABELS, PHASE_LABELS, RECORDING_FORMAT_NAMES, savedFormatSummary } from "./labels";

/** Nothing audible for this long: the page says so, as the likely reason is a muted or idle output. */
const SILENCE_HINT_MS = 5000;
const METER_FLOOR_DB = -60;

/** `1:05:09` or `05:09`; the clock of a recording, so not locale dependent. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const seconds = String(total % 60).padStart(2, "0");
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${String(minutes).padStart(2, "0")}:${seconds}`;
}

/** A peak (0..1) on a decibel scale from -60 dB to 0 dB, as a 0..1 fill. */
export function meterFill(peak: number): number {
  if (!(peak > 0)) return 0;
  return Math.min(1, Math.max(0, (20 * Math.log10(peak) - METER_FLOOR_DB) / -METER_FLOOR_DB));
}

/**
 * The recording itself: the clock, the level of both channels, what to know right now (silence,
 * a pause, a nearly full disk) and the buttons. The clock and meter come from the level events,
 * which re-render only this panel.
 */
export function RecordPanel({ snapshot, controller }: { snapshot: RecorderSnapshot | null; controller: RecorderController }) {
  const { t } = useTranslation("recorder");
  const level = useRecorderLevel(controller);
  const preferences = useAudioRecorderPreferences();
  const [pending, setPending] = useState<null | "start" | "pause" | "stop" | "discard">(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const phase = snapshot?.phase ?? "idle";
  const active = phase === "recording" || phase === "paused";
  const busy = pending !== null;

  const run = async (action: NonNullable<typeof pending>, work: () => Promise<void>) => {
    if (busy) return;
    setPending(action);
    try { await work(); } catch (error) { showToast(t(ERROR_LABELS[recorderErrorCodeOf(error)]), "error"); } finally { setPending(null); }
  };
  const start = () => run("start", () => controller.start({
    format: preferences.format, bitrateKbps: preferences.bitrateKbps, excludeOwnAudio: preferences.excludeOwnAudio,
    preventSleep: preferences.preventSleep, namePrefix: t("file_prefix"),
  }));

  const silentSeconds = Math.floor(level.silentMs / 1000);
  const hint = phase === "starting" ? t("record.starting_hint")
    : phase === "paused" ? t("record.paused_hint")
    : phase === "recording" && level.silentMs >= SILENCE_HINT_MS ? t("record.silence_hint", { seconds: silentSeconds })
    : phase === "idle" ? t("record.idle_hint") : null;
  const warning = snapshot?.lowDisk && active;
  const format = snapshot?.activeFormat ?? preferences.format;
  const formatLabel = active || phase === "starting" ? savedFormatSummary(t, format, preferences.bitrateKbps, RECORDING_FORMAT_NAMES) : null;
  // Before a recording the fixed format is shown; during one, what the capture really started with.
  const capture = active ? snapshot?.activeCapture ?? null : null;
  const specShown: CaptureSpec = capture ?? { sampleRate: CAPTURE_SAMPLE_RATE, channels: CAPTURE_CHANNELS, bitDepth: CAPTURE_BIT_DEPTH, sourceSampleRate: null, sourceChannels: null };
  const keysOf = (action: ShortcutAction): string | null => {
    const binding = snapshot?.shortcuts.bindings[action];
    return binding?.status === "active" && binding.accelerator ? formatAccelerator(binding.accelerator) : null;
  };
  const specNote = capture ? captureOriginSummary(t, capture) : phase === "idle" ? t("spec.fixed_hint") : null;

  return (
    <SmoothCorners data-testid="recorder-panel" data-phase={phase} radius={16} smoothing={0.72} className="flex flex-col gap-4 border bg-card p-4 text-card-foreground" asChild>
      <section aria-label={t("title")}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2 text-[13.5px] font-semibold">
            <Circle
              aria-hidden
              className={cn("size-2.5 shrink-0 fill-current", phase === "recording" ? "animate-pulse text-red-500 motion-reduce:animate-none" : phase === "paused" ? "text-amber-500" : "text-muted-foreground/60")}
            />
            <span data-testid="recorder-status" role="status" className="truncate">{t(PHASE_LABELS[phase])}</span>
          </div>
          {formatLabel ? <span data-testid="recorder-format-badge" className="shrink-0 rounded-smooth-md border bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{formatLabel}</span> : null}
        </div>

        <div className="flex flex-col items-center gap-4 py-2">
          <div
            data-testid="recorder-clock"
            aria-label={t("record.elapsed_label")}
            className={cn("text-5xl font-semibold tabular-nums tracking-tight transition-colors", active ? "text-foreground" : "text-muted-foreground/70")}
          >
            {formatClock(active ? level.recordedMs : 0)}
          </div>
          <div className="grid w-full max-w-md gap-2" role="group" aria-label={t("record.meter_label")}>
            <Meter testId="recorder-meter-left" label={t("record.meter_left")} peak={phase === "recording" ? level.peak[0] : 0} />
            <Meter testId="recorder-meter-right" label={t("record.meter_right")} peak={phase === "recording" ? level.peak[1] : 0} />
          </div>
        </div>

        <div data-testid="recorder-spec" data-actual={capture ? "true" : "false"} className="flex flex-col items-center gap-0.5 text-center text-[11px] leading-4 text-muted-foreground">
          <p>
            <span className="font-medium">{t(capture ? "spec.actual_label" : "spec.label")}</span>
            <span aria-hidden> · </span>
            <span data-testid="recorder-spec-value" className="tabular-nums">{captureSummary(t, specShown)}</span>
          </p>
          {specNote ? <p data-testid="recorder-spec-note" className="text-muted-foreground/80">{specNote}</p> : null}
        </div>

        <div className="min-h-5 text-center text-xs leading-5 text-muted-foreground">
          {hint ? <p data-testid="recorder-hint" role={phase === "recording" ? "status" : undefined} className={cn(phase === "recording" && "text-amber-700 dark:text-amber-400")}>{hint}</p> : null}
          {warning ? (
            <p data-testid="recorder-low-disk" role="alert" className="mt-1 flex items-center justify-center gap-1.5 text-amber-700 dark:text-amber-400">
              <TriangleAlert aria-hidden className="size-3.5 shrink-0" />{t("record.low_disk")}
            </p>
          ) : null}
        </div>

        <div className="flex items-center justify-center gap-2">
          {phase === "idle" || phase === "starting" ? (
            <ShortcutTip label={t("record.start")} keys={keysOf("start")}>
              <Button data-testid="recorder-start" size="lg" className="min-w-40" disabled={busy || phase === "starting" || !snapshot} onClick={() => void start()}>
                {pending === "start" || phase === "starting" ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <Circle className="fill-current text-red-500" />}
                {t("record.start")}
              </Button>
            </ShortcutTip>
          ) : (
            <>
              <ShortcutTip label={phase === "paused" ? t("record.resume") : t("record.pause")} keys={keysOf("pause")}>
                <Button data-testid="recorder-pause" variant="outline" size="lg" disabled={busy} onClick={() => void run("pause", phase === "paused" ? controller.resume : controller.pause)}>
                  {phase === "paused" ? <Play /> : <Pause />}
                  {phase === "paused" ? t("record.resume") : t("record.pause")}
                </Button>
              </ShortcutTip>
              <ShortcutTip label={t("record.stop")} keys={keysOf("stop")}>
                <Button data-testid="recorder-stop" size="lg" disabled={busy} onClick={() => void run("stop", controller.stop)}>
                  {pending === "stop" ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <Square className="fill-current" />}
                  {t("record.stop")}
                </Button>
              </ShortcutTip>
              <ShortcutTip label={t("record.discard")} keys={keysOf("discard")} always>
                <Button data-testid="recorder-discard" variant="ghost" size="icon-lg" disabled={busy} aria-label={t("record.discard")} onClick={() => setConfirmDiscard(true)}>
                  <Trash2 />
                </Button>
              </ShortcutTip>
            </>
          )}
        </div>

        <ConfirmDialog
          open={confirmDiscard}
          onOpenChange={setConfirmDiscard}
          title={t("record.discard_title")}
          description={t("record.discard_description")}
          confirmText={t("record.discard_confirm")}
          onConfirm={() => void run("discard", controller.discardActive)}
        />
      </section>
    </SmoothCorners>
  );
}

/** A button's tooltip with its shortcut; without a shortcut only `always` buttons (icon-only ones) keep a tooltip. */
function ShortcutTip({ label, keys, always, children }: { label: string; keys: string | null; always?: boolean; children: ReactElement }) {
  const { t } = useTranslation("recorder");
  if (!keys && !always) return children;
  return (
    <Tooltip delayDuration={350}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent sideOffset={6}>{keys ? t("shortcuts.tip", { label, keys }) : label}</TooltipContent>
    </Tooltip>
  );
}

function Meter({ testId, label, peak }: { testId: string; label: string; peak: number }) {
  const fill = meterFill(peak);
  return (
    <div className="flex items-center gap-2">
      <span aria-hidden className="w-3 shrink-0 text-center text-[11px] font-medium text-muted-foreground">{label}</span>
      <div
        data-testid={testId}
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={1}
        aria-valuenow={Number(fill.toFixed(2))}
        className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn("h-full origin-left rounded-full transition-transform duration-75 ease-out motion-reduce:transition-none", fill > 0.92 ? "bg-red-500" : fill > 0.75 ? "bg-amber-500" : "bg-emerald-500")}
          style={{ transform: `scaleX(${fill})` }}
        />
      </div>
    </div>
  );
}
