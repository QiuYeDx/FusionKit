import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence } from "motion/react";
import { Circle, LoaderCircle, LockKeyhole, Mic, MicOff, Pause, Play, Square, Trash2, TriangleAlert, Volume2 } from "lucide-react";
import ConfirmDialog from "@/components/ConfirmDialog";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { MorphTooltip } from "@/components/qiuye-ui/morph-tooltip";
import { SmoothCorners } from "@/components/qiuye-ui/smooth-corners";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { outputSize, videoBitsPerSecond, type Region, type ScreenSnapshot, type ScreenSource } from "@/screen-recorder/contract";
import { screenErrorCodeOf, useScreenProgress, type ScreenRecorderController } from "@/services/screen-recorder/controller";
import { useScreenRecorderPreferences, type CaptureMode } from "@/store/tools/media/useScreenRecorderPreferences";
import { showToast } from "@/utils/toast";
import { RowItem } from "../_shared/controls";
import { formatAccelerator } from "../AudioRecorder/accelerator";
import { formatClock } from "../AudioRecorder/clock";
import { formatBytes } from "../MediaConverter/format";
import { ERROR_LABELS, isMac, PHASE_LABELS } from "./labels";
import { SourcePicker } from "./SourcePicker";

/** What was chosen last, for as long as the application runs: the page may be left and opened again. */
let remembered: Partial<Record<ScreenSource["kind"], string>> = {};

/** Choosing what to record while nothing runs, and the clock, the sound and the buttons while something does. */
export function RecordPanel({ snapshot, controller }: { snapshot: ScreenSnapshot | null; controller: ScreenRecorderController }) {
  const { t, i18n } = useTranslation("screen");
  const preferences = useScreenRecorderPreferences();
  const { mode } = preferences;
  const phase = snapshot?.phase ?? "idle";
  const running = phase === "recording" || phase === "paused" || phase === "stopping";
  const idle = phase === "idle";
  const allowed = snapshot?.screenAccess === "granted";
  const [sources, setSources] = useState<ScreenSource[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [chosenId, setChosenId] = useState(remembered);
  useEffect(() => { remembered = chosenId; }, [chosenId]);
  const [framing, setFraming] = useState(false);
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [soundRefused, setSoundRefused] = useState(false);
  const kind = mode === "window" ? "window" : "screen";
  const chosen = sources?.find(source => source.id === chosenId[kind]) ?? null;
  // The frame belongs to the screen it was drawn on.
  const { region } = preferences;
  const frame = mode === "region" && region && chosen?.size && region.screen === chosen.name && region.width === chosen.size.width && region.height === chosen.size.height ? region.frame : null;
  const failed = useCallback((error: unknown) => showToast(t(ERROR_LABELS[screenErrorCodeOf(error)]), "error"), [t]);

  const request = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++request.current;
    setLoading(true);
    try {
      const found = await controller.call("listSources", { kind });
      if (mine !== request.current) return;
      setSources(found);
      // A screen is chosen for the user, a window only when it was chosen before and is still there.
      setChosenId(previous => found.some(source => source.id === previous[kind]) ? previous : { ...previous, [kind]: kind === "screen" ? found[0]?.id : undefined });
    } catch (error) { if (mine === request.current) { setSources([]); failed(error); } }
    finally { if (mine === request.current) setLoading(false); }
  }, [controller, kind, failed]);
  useEffect(() => { setSources(null); if (allowed && idle) void refresh(); }, [allowed, idle, refresh]);
  // The user comes back from another window: what can be recorded, or what macOS allows, may have changed.
  useEffect(() => {
    if (!idle) return;
    const look = () => { if (allowed) void refresh(); else void controller.load(); };
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [allowed, idle, refresh, controller]);
  useEffect(() => { if (!preferences.systemSound) setSoundRefused(false); }, [preferences.systemSound]);

  const run = async (work: () => Promise<unknown>) => {
    if (pending) return;
    setPending(true);
    try { await work(); } catch (error) { failed(error); } finally { setPending(false); }
  };
  const start = async (part = frame) => {
    if (!chosen) return;
    setSoundRefused(false);
    try {
      await controller.call("start", {
        sourceId: chosen.id, region: part, systemSound: preferences.systemSound, microphoneId: preferences.microphone ? preferences.microphoneId : null,
        resolution: preferences.resolution, fps: preferences.fps, quality: preferences.quality, countdown: preferences.countdown, minimize: preferences.minimize, namePrefix: t("file_prefix"),
        stopAfter: preferences.stopAfter, controls: preferences.controls ? { pause: t("record.pause"), resume: t("record.resume"), stop: t("record.stop"), cancel: t("common:action.cancel"),
          mute: t("sound.mute"), unmute: t("sound.unmute"), recording: t("status.recording"), paused: t("status.paused") } : null,
      });
    } catch (error) {
      if (screenErrorCodeOf(error) === "sound_denied" && isMac()) setSoundRefused(true);
      else failed(error);
    }
  };
  const pickFrame = async () => {
    if (!chosen) return;
    setFraming(true);
    let now: Region | null = null;
    try {
      const picked = await controller.call("pickRegion", { sourceId: chosen.id, initial: frame, hint: t("region.hint"), confirm: t("region.confirm"), start: t("record.start"), cancel: t("common:action.cancel") });
      if (picked && chosen.size) preferences.set({ region: { screen: chosen.name, ...chosen.size, frame: picked.region } });
      if (picked?.start) now = picked.region;
    } catch (error) { failed(error); } finally { setFraming(false); }
    if (now) await start(now);
  };

  const picture = chosen?.size && (frame ? { width: frame.width * chosen.size.width, height: frame.height * chosen.size.height } : chosen.size);
  const size = running ? snapshot?.active ?? null : picture ? outputSize(picture, preferences.resolution) : null;
  const fps = snapshot?.active?.fps ?? preferences.fps;
  const perMinute = !running && size ? (videoBitsPerSecond(size, preferences.fps, preferences.quality) + (preferences.systemSound || preferences.microphone ? 192_000 : 0)) * 60 / 8 : null;
  const spec = [size && `${size.width} × ${size.height}`, `${fps} fps`, perMinute && t("record.per_minute", { size: formatBytes(perMinute, i18n.language) })].filter(Boolean).join(" · ");
  const key = (accelerator: string | null | undefined) => accelerator ? formatAccelerator(accelerator, isMac()) : undefined;
  const ready = !!chosen && (mode !== "region" || !!frame);
  const hint = phase === "starting" ? t("record.starting_hint")
    : phase === "countdown" ? t(preferences.minimize ? "record.countdown_minimize" : "record.countdown_hint")
    : phase === "paused" ? t("record.paused_hint")
    : phase === "stopping" ? t("record.stopping_hint")
    : phase === "recording" ? (snapshot?.shortcuts.stop ? t("record.stop_hint", { keys: key(snapshot.shortcuts.stop) }) : t("record.stop_hint_no_keys"))
    : !allowed ? null : !chosen ? t(mode === "window" ? "record.choose_window" : "record.choose_screen") : mode === "region" && !frame ? t("record.choose_region") : t(mode === "window" ? "record.window_hint" : "record.idle_hint");

  return <SmoothCorners radius={16} smoothing={0.72} asChild data-testid="screen-panel" data-phase={phase} className="flex flex-col gap-4 border bg-card p-3 text-card-foreground">
    <section aria-label={t("title")} className="min-w-0">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2 text-[13.5px] font-semibold">
          <span aria-hidden className={cn("relative size-2.5 shrink-0 rounded-full transition-colors duration-300", phase === "recording" ? "bg-red-500" : idle ? "bg-muted-foreground/45" : "bg-amber-500")}>
            {phase === "recording" && <span className="media-record-ring absolute inset-0 rounded-full bg-inherit" />}
          </span>
          <span role="status" data-testid="screen-status" className="truncate">{t(PHASE_LABELS[phase])}</span>
        </div>
        <p data-testid="screen-spec" className="min-w-0 truncate text-[11px] tabular-nums text-muted-foreground">{spec}</p>
      </div>

      {idle && snapshot && !allowed && <div data-testid="screen-permission" role="alert" className="flex flex-wrap items-start gap-2.5 rounded-smooth-lg bg-amber-500/10 p-3 text-xs leading-5">
        <LockKeyhole aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <div className="min-w-48 flex-1 text-muted-foreground"><p className="font-medium text-foreground">{t("permission.title")}</p><p>{t("permission.body")}</p></div>
        <Button type="button" size="sm" variant="outline" data-testid="screen-permission-open" onClick={() => { controller.call("requestAccess", {}).catch(failed); }}>{t("permission.open")}</Button>
      </div>}
      {idle && allowed && <SourcePicker mode={mode} setMode={(next: CaptureMode) => preferences.set({ mode: next })} sources={sources} loading={loading} chosen={chosen}
        choose={source => setChosenId(previous => ({ ...previous, [kind]: source.id }))} region={frame} framing={framing} frame={() => void pickFrame()} refresh={() => void refresh()} disabled={framing} />}
      {!idle && <Running snapshot={snapshot!} controller={controller} />}

      <div className="text-center text-xs leading-5 text-muted-foreground">
        <DialogTransition transitionKey={soundRefused ? "sound" : ""} stageClassName="pb-3 text-left">{soundRefused && idle ? <div data-testid="screen-sound-refused" role="alert" className="flex flex-wrap items-start gap-2.5 rounded-smooth-lg bg-amber-500/10 p-3">
          <LockKeyhole aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="min-w-48 flex-1"><p className="font-medium text-foreground">{t("permission.sound_title")}</p><p>{t("permission.sound_body")}</p></div>
          <Button type="button" size="sm" variant="outline" onClick={() => { controller.call("requestAccess", {}).catch(failed); }}>{t("permission.open")}</Button>
        </div> : null}</DialogTransition>
        {hint && <p data-testid="screen-hint">{hint}</p>}
        {snapshot?.lowDisk && running && <p role="alert" className="flex items-center justify-center gap-1.5 text-amber-700 dark:text-amber-400"><TriangleAlert aria-hidden className="size-3.5 shrink-0" />{t("record.low_disk")}</p>}
      </div>

      <div className="relative flex min-h-10 flex-wrap items-center justify-center gap-2">
        <AnimatePresence initial={false} mode="popLayout">
          {idle && <RowItem key="start"><Button size="lg" className="min-w-40" data-testid="screen-start" disabled={!allowed || !ready || framing || loading && !sources} onClick={() => void start()}>
            <Circle className="fill-current text-red-500" />{t("record.start")}
          </Button></RowItem>}
          {(phase === "starting" || phase === "countdown") && <RowItem key="cancel"><Button size="lg" variant="outline" className="min-w-40" data-testid="screen-cancel" onClick={() => { controller.call("stop", {}).catch(failed); }}>
            {phase === "starting" && <LoaderCircle className="animate-spin motion-reduce:animate-none" />}{t("common:action.cancel")}
          </Button></RowItem>}
          {running && <RowItem key="pause"><MorphTooltip content={t(phase === "paused" ? "record.resume" : "record.pause")} shortcut={key(snapshot?.shortcuts.pause)}>
            <Button size="lg" variant="outline" data-testid="screen-pause" disabled={pending || phase === "stopping"} onClick={() => void run(() => controller.call(phase === "paused" ? "resume" : "pause", {}))}>
              {phase === "paused" ? <Play /> : <Pause />}{t(phase === "paused" ? "record.resume" : "record.pause")}
            </Button></MorphTooltip></RowItem>}
          {running && <RowItem key="stop"><MorphTooltip content={t("record.stop")} shortcut={key(snapshot?.shortcuts.stop)}>
            <Button size="lg" data-testid="screen-stop" disabled={pending || phase === "stopping"} onClick={() => void run(() => controller.call("stop", {}))}>
              {phase === "stopping" ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <Square className="fill-current" />}{t("record.stop")}
            </Button></MorphTooltip></RowItem>}
          {running && <RowItem key="discard"><MorphTooltip content={t("record.discard")}>
            <Button size="icon-lg" variant="ghost" data-testid="screen-discard" aria-label={t("record.discard")} disabled={pending || phase === "stopping"} onClick={() => setConfirming(true)}><Trash2 /></Button>
          </MorphTooltip></RowItem>}
        </AnimatePresence>
      </div>
      <ConfirmDialog open={confirming} onOpenChange={setConfirming} title={t("record.discard_title")} description={t("record.discard_body")} confirmText={t("record.discard")}
        onConfirm={() => void run(() => controller.call("discard", {}))} />
    </section>
  </SmoothCorners>;
}

/** Of its own, because the progress comes ten times a second. */
function Running({ snapshot, controller }: { snapshot: ScreenSnapshot; controller: ScreenRecorderController }) {
  const { t, i18n } = useTranslation("screen");
  const progress = useScreenProgress(controller);
  const live = snapshot.phase === "recording";
  const limit = snapshot.active?.stopAfterMs;
  const muted = !!snapshot.active?.microphoneMuted;
  const mute = () => { controller.call("mute", { muted: !muted }).catch(error => showToast(t(ERROR_LABELS[screenErrorCodeOf(error)]), "error")); };
  return <div className="flex flex-col items-center gap-3 py-3">
    <div data-testid="screen-clock" aria-label={t("record.elapsed")} className="text-5xl font-semibold tabular-nums tracking-tight">
      {snapshot.countdown ?? formatClock(progress.recordedMs)}
    </div>
    {limit ? <p data-testid="screen-limit" className="-mt-2 text-[11px] tabular-nums text-muted-foreground">{t("record.stops_at", { time: formatClock(limit) })}</p> : null}
    {live && progress.slowedTo !== null && <p role="status" data-testid="screen-slowed" className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400"><TriangleAlert aria-hidden className="size-3.5 shrink-0" />{t("record.slowed", { fps: progress.slowedTo })}</p>}
    <p className="flex max-w-full items-center gap-1.5 text-xs text-muted-foreground">
      <span className="truncate">{snapshot.active?.sourceName}</span>
      {progress.bytes > 0 && <span data-testid="screen-bytes" className="shrink-0 tabular-nums">· {formatBytes(progress.bytes, i18n.language)}</span>}
    </p>
    {(snapshot.active?.systemSound || snapshot.active?.microphone != null) && <div className="flex w-full max-w-sm flex-col gap-2">
      {snapshot.active.systemSound && <Meter icon={<Volume2 aria-hidden className="size-3.5" />} label={t("sound.system")} peak={live ? progress.system : 0} lost={progress.systemLost} />}
      {snapshot.active.microphone !== null && <Meter icon={<Mic aria-hidden className="size-3.5" />} label={snapshot.active.microphone || t("sound.microphone")} peak={live ? progress.microphone : 0} lost={progress.microphoneLost} muted={muted}
        action={<MorphTooltip content={t(muted ? "sound.unmute" : "sound.mute")}><Button type="button" size="icon-sm" variant={muted ? "secondary" : "ghost"} className="-my-1 size-7" data-testid="screen-mute" aria-pressed={muted}
          aria-label={t(muted ? "sound.unmute" : "sound.mute")} disabled={!live && snapshot.phase !== "paused"} onClick={mute}>{muted ? <MicOff /> : <Mic />}</Button></MorphTooltip>} />}
    </div>}
  </div>;
}

/** From −60 dB to full, the range in which a voice moves. */
const fill = (peak: number | null) => peak ? Math.min(1, Math.max(0, 1 + 20 * Math.log10(peak) / 60)) : 0;
function Meter({ icon, label, peak, lost, muted = false, action }: { icon: React.ReactNode; label: string; peak: number | null; lost: boolean; muted?: boolean; action?: React.ReactNode }) {
  const { t } = useTranslation("screen");
  return <div className="flex items-center gap-2 text-xs text-muted-foreground">
    {icon}<span className="w-24 truncate" title={label}>{label}</span>
    {lost || muted ? <span role="status" className={cn("flex-1", lost && "text-amber-700 dark:text-amber-400")}>{t(lost ? "sound.lost" : "sound.muted")}</span>
      : <span role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={1} aria-valuenow={Number(fill(peak).toFixed(2))} className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
        <span className="block h-full origin-left rounded-full bg-[var(--tool-media)] transition-transform duration-100 ease-out" style={{ transform: `scaleX(${fill(peak)})` }} />
      </span>}
    {action ?? <span aria-hidden className="size-7 -my-1" />}
  </div>;
}
