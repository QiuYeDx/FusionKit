import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "motion/react";
import { Captions, Mic, Square } from "lucide-react";
import { REALTIME_SUBTITLES_ROUTE } from "@/constants/router";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";
import { cn } from "@/lib/utils";
import { formatClock } from "@/pages/Tools/Media/AudioRecorder/clock";
import { ERROR_LABELS, isRealtimeSupported, statusLabel } from "@/pages/Tools/Subtitle/RealtimeSubtitles/labels";
import type { RealtimeStatus } from "@/realtime-subtitles/contract";
import { useSession } from "@/pages/Tools/Subtitle/RealtimeSubtitles/useSession";
import { getRealtime, realtimeErrorCodeOf, useRealtimeState } from "@/services/realtime-subtitles/controller";
import { useRealtimeSubtitlesPreferences } from "@/store/tools/realtime-subtitles/useRealtimeSubtitlesPreferences";
import { showSystemNotification } from "@/utils/notification";
import { showToast } from "@/utils/toast";

/** A session that pauses by itself says why, on whatever page and also when FusionKit is not in front. */
function useInterruptions(status: RealtimeStatus | null) {
  const { t } = useTranslation("realtime");
  const before = useRef<RealtimeStatus | null>(null);
  useEffect(() => {
    const previous = before.current;
    before.current = status;
    if (!status || !previous || previous.phase === "paused" || status.phase !== "paused" || !status.error) return;
    const title = t("toast.paused", { reason: t(ERROR_LABELS[status.error]) });
    showToast(title, "warning", { duration: 10_000 });
    if (!document.hasFocus()) showSystemNotification(t("title"), title);
  }, [status, t]);
}

/** What the panel of the subtitle window shows from now on is also what the next session begins with. */
function useDisplayOfWindow(status: RealtimeStatus | null) {
  const before = useRef<RealtimeStatus | null>(null);
  const set = useRealtimeSubtitlesPreferences(state => state.set);
  useEffect(() => {
    const previous = before.current, open = (one: RealtimeStatus) => one.phase !== "idle" || one.preview;
    before.current = status;
    if (status && previous && open(status) && open(previous) && status.display !== previous.display) set({ display: status.display });
  }, [status, set]);
}

/** Realtime subtitles in the title bar: on every page but its own a session shows its clock and can be stopped. */
export default function RealtimeSubtitlesCapsule() {
  return isRealtimeSupported() ? <Capsule /> : null;
}

function Capsule() {
  const { t } = useTranslation("realtime");
  const navigate = useNavigate();
  const elsewhere = useLocation().pathname !== REALTIME_SUBTITLES_ROUTE;
  const reduce = useReducedMotionPreference();
  const controller = getRealtime();
  const { status } = useRealtimeState(controller);
  const { start, failed, taskModel } = useSession(controller, status);
  // Native commands arrive on the dedicated, schema-checked bridge. The renderer chooses
  // whether this is safe to start now or needs the same confirmation as pressing Start.
  useEffect(() => window.realtimeSubtitles?.onShortcut(event => {
    if (event.kind === "saved" || event.kind === "error") {
      const message = event.kind === "saved" ? t("records.saved") : t(ERROR_LABELS[event.code]);
      showToast(message, event.kind === "saved" ? "success" : "error");
      if (!document.hasFocus()) showSystemNotification(t("title"), message);
      return;
    }
    const current = controller.getState().status;
    if (!current) return;
    const settings = useRealtimeSubtitlesPreferences.getState();
    const dialog = document.querySelector('[role="dialog"],[role="alertdialog"]');
    const configured = current.connections.some(c => c.region === settings.region && (c.key === "saved" || c.key === "session"));
    if (event.kind === "start" && current.phase !== "idle") return;
    if (event.kind === "export" && current.session?.id !== event.sessionId) return;
    if (!dialog && event.kind === "start" && settings.quickStart && settings.acknowledged && settings.autoSave !== null
      && settings.capture === "system" && configured && !controller.getUnits().length
      && (settings.display === "source" || settings.engine !== "task-model" || taskModel)) {
      void start(true).catch(error => {
        failed(error);
        void controller.call("showMain", {}).catch(failed);
        navigate(REALTIME_SUBTITLES_ROUTE);
      });
      return;
    }
    void controller.call("showMain", {}).catch(failed);
    if (dialog) { showToast(t("keys.close_dialog"), "warning"); return; }
    if (event.kind === "export" && !controller.getUnits().some(c => c.status !== "partial")) {
      showToast(t("errors.nothing_to_export"), "warning"); return;
    }
    if (elsewhere) navigate(REALTIME_SUBTITLES_ROUTE);
    controller.requestPanel(event.kind, event.kind === "export" ? event.sessionId : undefined);
  }), [controller, elsewhere, failed, navigate, start, t, taskModel]);
  useInterruptions(status);
  useDisplayOfWindow(status);
  const phase = status?.phase ?? "idle";
  const input = status?.session?.capture;
  const label = `${t("title")}${input && input !== "system" ? " · " + t(input === "both" ? "audio.both" : "audio.microphone") : ""} · ${t(statusLabel(status))} · ${formatClock(status?.activeMs ?? 0)}`;
  return <AnimatePresence initial={false}>
    {elsewhere && status && phase !== "idle" && <motion.div key="realtime" data-testid="titlebar-realtime" data-phase={phase}
      className="app-region-no-drag flex h-7 items-center overflow-hidden rounded-full border border-border/40 bg-background/60 text-xs backdrop-blur-md transition-colors duration-200 hover:border-border/80"
      initial={reduce ? false : { opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, scale: 0.9 }}
      transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}>
      <button type="button" data-testid="titlebar-realtime-open" aria-label={label} title={label} onClick={() => navigate(REALTIME_SUBTITLES_ROUTE)}
        className="flex h-full items-center gap-1.5 rounded-l-full pl-2.5 pr-1.5 outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <span aria-hidden className={cn("size-2 rounded-full", phase === "running" ? "animate-pulse bg-emerald-500 motion-reduce:animate-none" : "bg-amber-500")} />
        {input && input !== "system" && <Mic aria-hidden className="size-3.5" />}
        <Captions aria-hidden className="size-3.5" /><span className="tabular-nums">{formatClock(status.activeMs)}</span>
      </button>
      <button type="button" data-testid="titlebar-realtime-stop" aria-label={t("session.stop")} title={t("session.stop")} disabled={phase === "stopping"}
        className="flex h-full w-7 items-center justify-center rounded-r-full text-foreground/70 outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50"
        onClick={() => { controller.call("stop", {}).catch(error => showToast(t(ERROR_LABELS[realtimeErrorCodeOf(error)]), "error")); }}><Square className="size-2.5 fill-current" /></button>
    </motion.div>}
  </AnimatePresence>;
}
