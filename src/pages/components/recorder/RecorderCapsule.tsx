import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "motion/react";
import { Mic, Monitor, Square, VolumeX } from "lucide-react";
import type { RecorderSnapshot, RecordingItem } from "@/audio-recorder/contract";
import { AUDIO_RECORDER_ROUTE } from "@/constants/router";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";
import { cn } from "@/lib/utils";
import { formatClock } from "@/pages/Tools/Media/AudioRecorder/clock";
import { ERROR_LABELS, shortcutNotices, warningLabel } from "@/pages/Tools/Media/AudioRecorder/labels";
import { isAudioRecorderSupported } from "@/pages/Tools/_shared/toolMeta";
import { alertText } from "@/pages/Tools/Media/AudioRecorder/Monitor";
import { getRecorderController, recorderErrorCodeOf, useRecorderLevel, useRecorderState, type RecorderController } from "@/services/audio-recorder/controller";
import { startRequestOf, useAudioRecorderPreferences } from "@/store/tools/media/useAudioRecorderPreferences";
import { showToast } from "@/utils/toast";

/** A recording that ends says how, on whatever page: saved, or why not. What had ended before the window opened is not news. */
function useRecordingOutcomes(snapshot: RecorderSnapshot | null) {
  const { t } = useTranslation("recorder");
  const seen = useRef<Map<string, RecordingItem["status"]> | null>(null);
  useEffect(() => {
    if (!snapshot) return;
    const previous = seen.current;
    const next = new Map<string, RecordingItem["status"]>();
    for (const item of snapshot.recordings) {
      next.set(item.id, item.status);
      if (!previous) continue;
      const before = previous.get(item.id);
      if (item.status === "done" && (before === "encoding" || before === "interrupted")) {
        const warning = warningLabel(item.warning);
        const message = t(before === "interrupted" ? "toast.recovered" : "toast.saved", { name: item.fileName });
        if (warning) showToast(message, "warning", { description: t(warning) });
        else showToast(message, "success");
      } else if (item.status === "failed" && (before === "encoding" || !previous.has(item.id))) {
        showToast(t("toast.failed", { reason: t(ERROR_LABELS[item.failure ?? "unknown"]) }), "error");
      }
    }
    seen.current = next;
  }, [snapshot, t]);
}

/**
 * A recording started by a global shortcut is made by the main process, which has no access to the
 * settings: it is told them whenever they change (and what to say, in this language).
 */
function useShortcutPreferences(controller: RecorderController) {
  const { t } = useTranslation("recorder");
  const preferences = useAudioRecorderPreferences();
  const request = JSON.stringify(startRequestOf(preferences, t("file_prefix")));
  useEffect(() => {
    controller.syncPreferences({ start: JSON.parse(request), notices: shortcutNotices(t) }).catch(() => undefined);
  }, [controller, request, t]);
}

/**
 * The recorder's presence in the title bar: while a recording runs, every page shows its clock and
 * can stop it; the recorder's own page already does, so it is left out there. It also holds what the
 * recorder needs while its page is closed (the outcome messages, the settings shortcuts use).
 */
export default function RecorderCapsule() {
  return isAudioRecorderSupported() ? <Capsule /> : null;
}

function Capsule() {
  const { t } = useTranslation("recorder");
  const navigate = useNavigate();
  const onRecorderPage = useLocation().pathname === AUDIO_RECORDER_ROUTE;
  const reduceMotion = useReducedMotionPreference();
  const controller = getRecorderController();
  const { snapshot } = useRecorderState(controller);
  const [stopping, setStopping] = useState(false);
  useRecordingOutcomes(snapshot);
  useShortcutPreferences(controller);
  const phase = snapshot?.phase;
  const shown = !onRecorderPage && (phase === "recording" || phase === "paused");

  const stop = () => {
    if (stopping) return;
    setStopping(true);
    controller.stop().catch(error => showToast(t(ERROR_LABELS[recorderErrorCodeOf(error)]), "error")).finally(() => setStopping(false));
  };

  return (
    <AnimatePresence initial={false}>
      {shown && (
        <motion.div key="recorder" data-testid="titlebar-recorder" data-phase={phase}
          className="app-region-no-drag flex h-7 items-center overflow-hidden rounded-full border border-border/40 bg-background/60 text-xs backdrop-blur-md transition-colors duration-200 hover:border-border/80"
          initial={reduceMotion ? false : { opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} exit={reduceMotion ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, scale: 0.9 }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}>
          <ClockButton lowDisk={!!snapshot?.lowDisk} controller={controller} dual={!!snapshot?.mix} input={snapshot?.inputLabel !== undefined} paused={phase === "paused"} waiting={snapshot?.waitingForSound === true} muted={snapshot?.appMuted === true} onOpen={() => navigate(AUDIO_RECORDER_ROUTE)} />
          <button type="button" data-testid="titlebar-recorder-stop" aria-label={t("titlebar.stop")} title={t("titlebar.stop")} disabled={stopping}
            className="flex h-full w-7 items-center justify-center rounded-r-full text-foreground/70 outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50"
            onClick={stop}><Square className="size-2.5 fill-current" /></button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Of its own, because the clock re-renders fifteen times a second. */
function ClockButton({ controller, dual, input, paused, waiting, muted, lowDisk, onOpen }: { lowDisk: boolean; controller: RecorderController; input: boolean; dual: boolean; paused: boolean; waiting: boolean; muted: boolean; onOpen: () => void }) {
  const { t } = useTranslation("recorder");
  const level = useRecorderLevel(controller);
  const time = formatClock(level.recordedMs);
  const warning = paused || waiting ? "" : lowDisk ? t("record.low_disk")
    : level.alerts?.[0] ? alertText(t, level.alerts[0]) : "";
  const label = `${waiting ? t("record.status.waiting") : paused ? t("titlebar.paused", { time }) : t("titlebar.recording", { time })}${muted ? ` · ${t("titlebar.muted")}` : ""} · ${t("titlebar.open")}`;
  return (
    <button type="button" data-testid="titlebar-recorder-open" aria-label={t(dual ? "dual.title" : input ? "input.source" : "input.system") + " · " + label + (warning ? " · " + warning : "")} title={warning || label} onClick={onOpen}
      className="flex h-full items-center gap-1.5 rounded-l-full pl-2.5 pr-1.5 outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
      <span aria-hidden className={cn("size-2 rounded-full", paused || waiting ? "bg-amber-500" : "animate-pulse bg-red-500 motion-reduce:animate-none")} />
      {dual ? <span data-testid="titlebar-dual" className="text-xs">{t("dual.short")}</span> : input ? <Mic data-testid="titlebar-input" className="size-3.5" /> : <Monitor className="size-3.5" />}
      <span className="tabular-nums">{time}</span>
      {warning && <span className="max-w-40 truncate text-amber-700 dark:text-amber-400" data-testid="titlebar-recorder-alert">{warning}</span>}
      {muted ? <VolumeX aria-hidden data-testid="titlebar-recorder-muted" className="size-3 text-muted-foreground" /> : null}
    </button>
  );
}
