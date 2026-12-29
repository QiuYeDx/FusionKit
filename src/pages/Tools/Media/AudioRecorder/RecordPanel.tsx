import { useEffect, useRef, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Circle, Flag, LoaderCircle, LockKeyhole, Mic, Pause, Play, Square, Trash2, TriangleAlert } from "lucide-react";
import { SmoothCorners } from "@/components/qiuye-ui/smooth-corners";
import ConfirmDialog from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { MorphTooltip } from "@/components/qiuye-ui/morph-tooltip";
import { cn } from "@/lib/utils";
import { CAPTURE_BIT_DEPTH, CAPTURE_SAMPLE_RATE, INPUT_TEST_MS, type CaptureSpec, type RecorderSnapshot, type ShortcutAction } from "@/audio-recorder/contract";
import { AnimatePresence, motion } from "motion/react";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";
import { MOVE, RowItem, Swap } from "../_shared/controls";
import { DualMixer } from "./DualMixer";
import { CheckSummary, DurationEstimate, alertText } from "./Monitor";
import { accumulateCheck, type InputCheck } from "@/audio-recorder/monitor";
import { InputPicker } from "./InputPicker";
import { recorderErrorCodeOf, useRecorderLevel, type RecorderController } from "@/services/audio-recorder/controller";
import { startRequestOf, useAudioRecorderPreferences } from "@/store/tools/media/useAudioRecorderPreferences";
import { showToast } from "@/utils/toast";
import { formatAccelerator } from "./accelerator";
import { formatClock } from "./clock";
import { captureOriginSummary, captureSummary, ERROR_LABELS, isMacRecorder, PHASE_LABELS, savedFormatSummary } from "./labels";
import { meterFill, Waveform } from "./Waveform";

/** Nothing audible for this long: the page says so, as the likely reason is a muted or idle output. */
const SILENCE_HINT_MS = 5000;

/**
 * The recording itself: the clock, the sound of the last seconds, what to know right now (silence,
 * a pause, when it will stop by itself, a nearly full disk) and the buttons. The clock and meter come from the level events,
 * which re-render only this panel.
 */
export function RecordPanel({ snapshot, controller }: { snapshot: RecorderSnapshot | null; controller: RecorderController }) {
  const { t } = useTranslation("recorder");
  const level = useRecorderLevel(controller);
  const preferences = useAudioRecorderPreferences();
  const [pending, setPending] = useState<null | "start" | "pause" | "stop" | "discard">(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  /** macOS refused: said in the panel, because it stays true until the user changes a system setting. */
  const [refused, setRefused] = useState(false);
  const phase = snapshot?.phase ?? "idle";
  const active = phase === "recording" || phase === "paused";
  const busy = pending !== null;
  const testing = !!snapshot?.testingInput;
  const preparing = phase === "idle" || (phase === "starting" && !snapshot?.activeId);
  const dual = preparing ? preferences.dual : !!snapshot?.mix;
  const input = testing || (preparing ? preferences.inputMode : snapshot?.inputLabel !== undefined);
  const [listing, setListing] = useState(false);
  const [testNote, setTestNote] = useState<"heard" | "silent" | null>(null);
  const [inputError, setInputError] = useState<ReturnType<typeof recorderErrorCodeOf> | null>(null);
  const heard = useRef(false);
  const [check, setCheck] = useState<InputCheck | null>(null);
  const wasTesting = useRef(false);
  const startingHere = useRef(false);
  useEffect(() => {
    if (testing && level.dual) setCheck(previous => accumulateCheck(previous, level.dual!));
    if (testing && Math.max(...level.peak) > 0.008) heard.current = true;
    if (!testing && wasTesting.current) setTestNote(heard.current ? "heard" : "silent");
    wasTesting.current = testing;
  }, [level, testing]);
  useEffect(() => {
    setTestNote(null);
    setInputError(null);
    setRefused(false);
    setCheck(null);
  }, [preferences.inputMode, preferences.inputId, preferences.dual, preferences.mix]);
  useEffect(() => {
    const release = () => {
      if (startingHere.current) void controller.cancelStart().catch(() => undefined);
      void controller.stopInputTest().catch(() => undefined);
    };
    window.addEventListener("pagehide", release);
    return () => { window.removeEventListener("pagehide", release); release(); };
  }, [controller]);
  const tryInput = async () => {
    heard.current = false;
    setTestNote(null);
    setInputError(null);
    setCheck(dual ? { system: 0, input: 0, missing: 0, clipped: false } : null);
    try { await controller.testInput(preferences.inputId, dual ? preferences.mix : undefined, preferences.excludeOwnAudio); }
    catch (error) {
      setInputError(recorderErrorCodeOf(error));
    }
  };

  const run = async (action: NonNullable<typeof pending>, work: () => Promise<void>) => {
    if (busy) return;
    setPending(action);
    startingHere.current = action === "start";
    try {
      await work();
      if (action === "start") setRefused(false);
    } catch (error) {
      const code = recorderErrorCodeOf(error);
      if (input && action === "start") setInputError(code);
      else if (code === "permission_denied") setRefused(true);
      else showToast(t(ERROR_LABELS[code]), "error");
    } finally { startingHere.current = false; setPending(null); }
  };
  const start = () => run("start", () => {
    setTestNote(null);
    setInputError(null);
    setCheck(null);
    const request = startRequestOf(preferences, t(dual ? "dual.prefix" : input ? "input.prefix" : "file_prefix"));
    if (dual) return controller.start({ ...request, channels: 2, inputId: preferences.inputId, mix: preferences.mix });
    return controller.start(input ? { ...request, inputId: preferences.inputId, excludeOwnAudio: false } : request);
  });

  const waiting = active && snapshot?.waitingForSound === true;
  const mac = isMacRecorder();
  const marks = snapshot?.activeMarks?.length ?? 0;
  const reduce = useReducedMotionPreference();
  const silentSeconds = Math.floor(level.silentMs / 1000);
  const quiet = phase === "recording" && !waiting && level.silentMs >= SILENCE_HINT_MS;
  // The settings are locked while recording, so they are the ones this recording runs with (a shortcut uses them too).
  const silenceStop = controller.getWaveform().heard ? preferences.silenceStopSec : null;
  const remainingMs = phase === "recording" && preferences.maxDurationMin ? preferences.maxDurationMin * 60_000 - level.recordedMs : null;
  /** What to say, and its kind: a new number in the same sentence is not a new hint. */
  const [hintKind, hint] = testing ? ["testing", t(dual ? "monitor.prompt" : "input.testing_hint")]
    : phase === "idle" && testNote && snapshot?.testEnded && !inputError ? ["lost", t("dual.lost")]
    : phase === "idle" && dual && check && !inputError ? ["result", <CheckSummary check={check} />]
    : phase === "idle" && input && inputError ? ["error-" + inputError, t(ERROR_LABELS[inputError])]
    : phase === "starting" && input ? ["starting", t("input.connecting")]
    : phase === "starting" ? ["starting", mac ? t("record.starting_hint_mac") : t("record.starting_hint")]
    : phase === "paused" && input ? ["paused", t("input.paused")]
    : phase === "paused" ? ["paused", t("record.paused_hint")]
    : waiting ? ["waiting", t("record.waiting_hint")]
    : quiet && silenceStop ? ["quiet", t("record.silence_stop_hint", { seconds: silentSeconds, limit: silenceStop })]
    : quiet && input ? ["quiet", t("input.silent")]
    : quiet ? ["quiet", mac ? t("record.silence_hint_mac", { seconds: silentSeconds }) : t("record.silence_hint", { seconds: silentSeconds })]
    : remainingMs !== null ? ["remaining", t("record.remaining_hint", { time: formatClock(Math.max(0, remainingMs) + 999) })]
    : phase === "idle" && input ? ["input-" + testNote, t(testNote === "heard" ? "input.heard" : testNote === "silent" ? "input.silent" : "input.idle")]
    : phase === "idle" && !refused ? ["idle", t("record.idle_hint")] : ["none", null];
  const warning = snapshot?.lowDisk && active;
  // Before a recording, what the next one will be; during one, what the capture really started with.
  const capture = active ? snapshot?.activeCapture ?? null : null;
  const specShown: CaptureSpec = capture ?? { sampleRate: CAPTURE_SAMPLE_RATE, channels: dual ? 2 : preferences.channels, bitDepth: CAPTURE_BIT_DEPTH, sourceSampleRate: null, sourceChannels: null };
  const origin = capture ? captureOriginSummary(t, capture, input) : null;
  const formatLabel = savedFormatSummary(t, snapshot?.activeFormat ?? preferences.format, preferences.bitrateKbps);
  const keysOf = (action: ShortcutAction): string | null => {
    const binding = snapshot?.shortcuts.bindings[action];
    return binding?.status === "active" && binding.accelerator ? formatAccelerator(binding.accelerator) : null;
  };

  return (
    <SmoothCorners data-testid="recorder-panel" data-phase={phase} radius={16} smoothing={0.72} className={cn("flex flex-col gap-4 border bg-card p-4 text-card-foreground", dual && "gap-3")} asChild>
      <section aria-label={t("title")} className="min-w-0">
        <InputPicker input={input} dual={dual} locked={phase !== "idle" || testing || busy || !snapshot}
          label={snapshot?.inputLabel} controller={controller} onListing={setListing} />
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2 text-[13.5px] font-semibold">
            <span aria-hidden className={cn("relative size-2.5 shrink-0 rounded-full transition-colors duration-300", phase === "recording" && !waiting ? "bg-red-500" : active ? "bg-amber-500" : testing ? "bg-sky-500" : "bg-muted-foreground/45")}>
              {(phase === "recording" && !waiting || testing) && <span className="media-record-ring absolute inset-0 rounded-full bg-inherit" />}
            </span>
            <span data-testid="recorder-status" role="status" className="truncate">{testing ? t("input.testing") : waiting && phase === "recording" ? t("record.status.waiting") : t(PHASE_LABELS[phase])}</span>
          </div>
          <p data-testid="recorder-spec" data-actual={capture ? "true" : "false"} title={origin ?? undefined} className="min-w-0 truncate text-[11px] tabular-nums text-muted-foreground">
            {testing ? <span data-testid="input-peak" className="tabular-nums">
              {Math.max(...level.peak) > 0 ? Math.max(-60, 20 * Math.log10(Math.max(...level.peak))).toFixed(1) : "−∞"} dBFS
            </span> : <>
              {snapshot?.partNumber && <span data-testid="recorder-volume">{t("volumes.part", { number: snapshot.partNumber })} · </span>}
              <span data-testid="recorder-format-badge">{formatLabel}</span>
              <span aria-hidden> · </span>
              <span data-testid="recorder-spec-value">{captureSummary(t, specShown)}</span>
            </>}
          </p>
        </div>

        <div className={cn("flex flex-col items-center gap-4 py-2", dual && "gap-3 py-0")}>
          <div
            data-testid="recorder-clock"
            aria-label={t(testing ? "input.testing" : "record.elapsed_label")}
            className={cn("text-5xl font-semibold tabular-nums tracking-tight transition-colors duration-300", active || testing ? "text-foreground" : "text-muted-foreground/70")}
          >
            {formatClock(testing ? Math.ceil(Math.max(0, INPUT_TEST_MS - level.recordedMs) / 1000) * 1000 : active ? level.recordedMs : 0)}
          </div>
          <div className="w-full" role="group" aria-label={t("record.meter_label")}>
            <DialogTransition transitionKey={dual ? "mixer" : "wave"}>
              {dual ? <DualMixer controller={controller} level={level} mix={snapshot?.mix ?? preferences.mix} change={preferences.setMix}
                locked={phase !== "idle" || busy || testing} live={phase === "recording" || testing} /> : <Waveform controller={controller} live={testing || phase === "recording"} />}
            </DialogTransition>
            <Meter testId="recorder-meter-left" label={t("record.meter_left")} peak={testing || phase === "recording" ? level.peak[0] : 0} />
            <Meter testId="recorder-meter-right" label={t("record.meter_right")} peak={testing || phase === "recording" ? level.peak[1] : 0} />
          </div>
        </div>

        <div className="text-center text-xs leading-5 text-muted-foreground">
          <DialogTransition transitionKey="refused" stageClassName="pb-3 text-left">{refused && !active ? (
            <div data-testid="recorder-permission" role="alert" className="flex items-start gap-2.5 rounded-smooth-lg bg-amber-500/10 p-3 text-xs leading-5">
              <LockKeyhole aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="min-w-0 flex-1">
                <p className="font-medium text-foreground">{t("record.permission_title")}</p>
                <p>{t("record.permission_body")}</p>
              </div>
              <Button type="button" variant="outline" size="sm" className="shrink-0" data-testid="recorder-permission-open"
                onClick={() => { controller.openPrivacySettings().catch(error => showToast(t(ERROR_LABELS[recorderErrorCodeOf(error)]), "error")); }}>{t("record.permission_open")}</Button>
            </div>
          ) : null}</DialogTransition>
          <div className="relative min-h-5">
            <Swap id={hintKind ?? "none"} testId={hint ? "recorder-hint" : undefined} role={inputError ? "alert" : quiet || waiting || testing ? "status" : undefined}
              className={cn("w-full tabular-nums", quiet && "text-amber-700 dark:text-amber-400", inputError && input && "text-destructive")}>{hint}</Swap>
          </div>
          <DialogTransition transitionKey="sources" stageClassName="flex flex-wrap justify-center gap-2 pt-2 pb-px">{dual && inputError && phase === "idle" && <>
            <Button variant="outline" size="sm" onClick={() => preferences.setInputMode(false)}>{t("input.system")}</Button>
            <Button variant="outline" size="sm" onClick={() => preferences.setInputMode(true)}>{t("input.source")}</Button>
          </>}</DialogTransition>
          {phase === "idle" && !testing && snapshot && <DurationEstimate controller={controller} snapshot={snapshot} />}
          {phase === "recording" && !waiting && level.alerts?.map(issue => <p key={issue.kind + issue.role}
            className="text-amber-700 dark:text-amber-400" data-testid="recorder-signal-alert">{alertText(t, issue)}</p>)}
          <DialogTransition transitionKey="disk" stageClassName="pt-1">{warning ? (
            <p data-testid="recorder-low-disk" role="alert" className="flex items-center justify-center gap-1.5 text-amber-700 dark:text-amber-400">
              <TriangleAlert aria-hidden className="size-3.5 shrink-0" />{t("record.low_disk")}
            </p>
          ) : null}</DialogTransition>
        </div>

        <div className="relative flex min-h-9 flex-wrap items-center justify-center gap-2">
          <AnimatePresence initial={false} mode="popLayout">
            {input && phase === "idle" && <RowItem key="test"><Button data-testid="recorder-test-input" size="lg" variant="outline"
              disabled={busy || listing || !snapshot}
              onClick={() => testing ? void controller.stopInputTest().catch(error => showToast(t(ERROR_LABELS[recorderErrorCodeOf(error)]), "error")) : void tryInput()}>
              {testing ? <Square /> : <Mic />}{t(testing ? "input.stop_test" : dual ? "monitor.checkBoth" : "input.test")}
            </Button></RowItem>}
            {active && <RowItem key="pause"><ShortcutTip label={phase === "paused" ? t("record.resume") : t("record.pause")} keys={keysOf("pause")}>
              <Button data-testid="recorder-pause" variant="outline" size="lg" disabled={busy} onClick={() => void run("pause", phase === "paused" ? controller.resume : controller.pause)}>
                {phase === "paused" ? <Play /> : <Pause />}
                {phase === "paused" ? t("record.resume") : t("record.pause")}
              </Button>
            </ShortcutTip></RowItem>}
            {active && <RowItem key="mark"><ShortcutTip label={t("record.mark_hint")} keys={keysOf("mark")} always>
              <Button data-testid="recorder-mark" variant="outline" size="lg" disabled={busy || waiting || phase !== "recording"}
                onClick={() => { controller.mark().catch(error => showToast(t(ERROR_LABELS[recorderErrorCodeOf(error)]), "error")); }}>
                <Flag />{t("record.mark")}
                {marks > 0 && <motion.span key={marks} data-testid="recorder-mark-count" className="min-w-4 rounded-full bg-[color-mix(in_oklab,var(--tool-media)_16%,transparent)] px-1.5 text-[11px] leading-[18px] tabular-nums text-[var(--tool-media)]"
                  initial={{ scale: reduce ? 1 : 1.35 }} animate={{ scale: 1 }} transition={MOVE}>{marks}</motion.span>}
              </Button>
            </ShortcutTip></RowItem>}
            {testing ? null : phase === "starting" ? (
              <RowItem key="cancel"><Button data-testid="recorder-cancel-start" size="lg" variant="outline" className="min-w-40"
                onClick={() => void controller.cancelStart().catch(error => showToast(t(ERROR_LABELS[recorderErrorCodeOf(error)]), "error"))}>
                <LoaderCircle className="animate-spin motion-reduce:animate-none" />{t("common:action.cancel")}
              </Button></RowItem>
            ) : phase === "idle" ? (
              <RowItem key="start"><ShortcutTip label={t("record.start")} keys={input ? null : keysOf("start")}>
                <Button data-testid="recorder-start" size="lg" className="min-w-40" disabled={listing || busy || !snapshot || (dual && !preferences.mix.system && !preferences.mix.input)} onClick={() => void start()}>
                  {pending === "start" ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <Circle className="fill-current text-red-500" />}
                  {t("record.start")}
                </Button>
              </ShortcutTip></RowItem>
            ) : (
              <RowItem key="stop"><ShortcutTip label={t("record.stop")} keys={keysOf("stop")}>
                <Button data-testid="recorder-stop" size="lg" disabled={busy} onClick={() => void run("stop", controller.stop)}>
                  {pending === "stop" ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <Square className="fill-current" />}
                  {t("record.stop")}
                </Button>
              </ShortcutTip></RowItem>
            )}
            {active && <RowItem key="discard"><ShortcutTip label={t("record.discard")} keys={keysOf("discard")} always>
              <Button data-testid="recorder-discard" variant="ghost" size="icon-lg" disabled={busy} aria-label={t("record.discard")} onClick={() => setConfirmDiscard(true)}>
                <Trash2 />
              </Button>
            </ShortcutTip></RowItem>}
          </AnimatePresence>
        </div>

        <ConfirmDialog
          open={confirmDiscard}
          onOpenChange={setConfirmDiscard}
          title={t("record.discard_title")}
          description={t(snapshot?.partNumber && snapshot.partNumber > 1 ? "volumes.discard" : "record.discard_description")}
          confirmText={t("record.discard_confirm")}
          onConfirm={() => void run("discard", controller.discardActive)}
        />
      </section>
    </SmoothCorners>
  );
}

/** A button's tooltip with its shortcut; without a shortcut only `always` buttons (icon-only ones) keep a tooltip. */
function ShortcutTip({ label, keys, always, children }: { label: string; keys: string | null; always?: boolean; children: ReactElement }) {
  if (!keys && !always) return children;
  return <MorphTooltip content={label} shortcut={keys ?? undefined}>{children}</MorphTooltip>;
}

/** The level as a number for assistive technology; on screen the waveform shows it. */
function Meter({ testId, label, peak }: { testId: string; label: string; peak: number }) {
  return <span className="sr-only" data-testid={testId} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={1} aria-valuenow={Number(meterFill(peak).toFixed(2))} />;
}
