import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "motion/react";
import { MonitorDot, Square } from "lucide-react";
import { SCREEN_RECORDER_ROUTE } from "@/constants/router";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";
import { cn } from "@/lib/utils";
import { formatClock } from "@/pages/Tools/Media/AudioRecorder/clock";
import { ERROR_LABELS, isScreenRecorderSupported, warningLabel } from "@/pages/Tools/Media/ScreenRecorder/labels";
import type { ScreenItem, ScreenSnapshot } from "@/screen-recorder/contract";
import { getScreenRecorder, screenErrorCodeOf, useScreenProgress, useScreenState, type ScreenRecorderController } from "@/services/screen-recorder/controller";
import { useQuickStart } from "@/services/screen-recorder/quick-start";
import { showSystemNotification } from "@/utils/notification";
import { showToast } from "@/utils/toast";

/** A recording that ends says how, on whatever page. What had ended before the window opened is not news. */
function useOutcomes(snapshot: ScreenSnapshot | null, reveal: (id: string) => void) {
  const { t } = useTranslation("screen");
  const show = useRef(reveal);
  show.current = reveal;
  const seen = useRef<Map<string, ScreenItem["status"]> | null>(null);
  useEffect(() => {
    if (!snapshot) return;
    const before = seen.current;
    seen.current = new Map(snapshot.recordings.map(item => [item.id, item.status]));
    if (!before) return;
    for (const item of snapshot.recordings) {
      if (before.get(item.id) === item.status) continue;
      if (item.status === "done") {
        const warning = warningLabel(item.warning);
        const title = t("toast.saved", { name: item.fileName });
        showToast(title, warning && item.warning !== "capture_slow" ? "warning" : "success", { description: warning ? t(warning) : undefined, duration: 8000, action: { label: t("item.reveal"), onClick: () => show.current(item.id) } });
        // Stopped from another window: the notice inside FusionKit would go unseen.
        if (!document.hasFocus()) showSystemNotification(t("title"), title);
      } else if (item.status === "failed") {
        const title = t("toast.failed", { reason: t(ERROR_LABELS[item.failure ?? "unknown"]) });
        showToast(title, "error");
        if (!document.hasFocus()) showSystemNotification(t("title"), title);
      }
    }
  }, [snapshot, t]);
}

/** The start key works while FusionKit is not in front, so a refusal has to reach the user there. */
function useRefusals(controller: ScreenRecorderController) {
  const { t } = useTranslation("screen");
  useEffect(() => controller.onRefused(code => {
    const title = t("toast.refused", { reason: t(ERROR_LABELS[code]) });
    showToast(title, "error");
    if (!document.hasFocus()) showSystemNotification(t("title"), title);
  }), [controller, t]);
}

/** The screen recorder in the title bar: on every page but its own a running recording shows its clock and can be stopped. */
export default function ScreenRecorderCapsule() {
  return isScreenRecorderSupported() ? <Capsule /> : null;
}

function Capsule() {
  const { t } = useTranslation("screen");
  const navigate = useNavigate();
  const elsewhere = useLocation().pathname !== SCREEN_RECORDER_ROUTE;
  const reduce = useReducedMotionPreference();
  const controller = getScreenRecorder();
  const { snapshot } = useScreenState(controller);
  useOutcomes(snapshot, id => { controller.call("reveal", { id }).catch(error => showToast(t(ERROR_LABELS[screenErrorCodeOf(error)]), "error")); });
  useQuickStart(controller);
  useRefusals(controller);
  const phase = snapshot?.phase;
  return <AnimatePresence initial={false}>
    {elsewhere && (phase === "recording" || phase === "paused" || phase === "stopping") && <motion.div key="screen" data-testid="titlebar-screen" data-phase={phase}
      className="app-region-no-drag flex h-7 items-center overflow-hidden rounded-full border border-border/40 bg-background/60 text-xs backdrop-blur-md transition-colors duration-200 hover:border-border/80"
      initial={reduce ? false : { opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, scale: 0.9 }}
      transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}>
      <Clock paused={phase === "paused"} onOpen={() => navigate(SCREEN_RECORDER_ROUTE)} />
      <button type="button" data-testid="titlebar-screen-stop" aria-label={t("record.stop")} title={t("record.stop")} disabled={phase === "stopping"}
        className="flex h-full w-7 items-center justify-center rounded-r-full text-foreground/70 outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50"
        onClick={() => { controller.call("stop", {}).catch(error => showToast(t(ERROR_LABELS[screenErrorCodeOf(error)]), "error")); }}><Square className="size-2.5 fill-current" /></button>
    </motion.div>}
  </AnimatePresence>;
}

function Clock({ paused, onOpen }: { paused: boolean; onOpen: () => void }) {
  const { t } = useTranslation("screen");
  const time = formatClock(useScreenProgress().recordedMs);
  const label = `${t(paused ? "status.paused" : "status.recording")} · ${time}`;
  return <button type="button" data-testid="titlebar-screen-open" aria-label={label} title={label} onClick={onOpen}
    className="flex h-full items-center gap-1.5 rounded-l-full pl-2.5 pr-1.5 outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
    <span aria-hidden className={cn("size-2 rounded-full", paused ? "bg-amber-500" : "animate-pulse bg-red-500 motion-reduce:animate-none")} />
    <MonitorDot aria-hidden className="size-3.5" /><span className="tabular-nums">{time}</span>
  </button>;
}
