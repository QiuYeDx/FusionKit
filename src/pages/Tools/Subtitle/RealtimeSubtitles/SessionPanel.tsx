import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence } from "motion/react";
import { AppWindow, Captions, LoaderCircle, Lock, Pause, Play, Square, TriangleAlert, Volume2 } from "lucide-react";
import ConfirmDialog from "@/components/ConfirmDialog";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { MorphTooltip } from "@/components/qiuye-ui/morph-tooltip";
import { SmoothCorners } from "@/components/qiuye-ui/smooth-corners";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { RealtimeErrorCode, RealtimeStatus } from "@/realtime-subtitles/contract";
import { parseGlossary } from "@/realtime-subtitles/glossary";
import { hourlyCost, PRICES_CHECKED } from "@/realtime-subtitles/pricing";
import { realtimeErrorCodeOf, useRealtimeUnits, type RealtimeController } from "@/services/realtime-subtitles/controller";
import { limitsOf, useRealtimeSubtitlesPreferences } from "@/store/tools/realtime-subtitles/useRealtimeSubtitlesPreferences";
import { RowItem } from "../../Media/_shared/controls";
import { formatClock } from "../../Media/AudioRecorder/clock";
import { InfoHint } from "../../_shared/ui/InfoHint";
import { AUDIO_LABELS } from "./AudioSelection";
import { SpeakerStatus } from "./Speakers";
import { ConnectionDialog } from "./ConnectionDialog";
import { ERROR_LABELS, formatMoney, isMac, LANGUAGE_LABELS, PAUSE_LABELS, REGION_LABELS, statusLabel } from "./labels";
import { useSession } from "./useSession";

/** Starting a session, what it is doing and what it has cost, and ending it. */
export function SessionPanel({ status, controller }: { status: RealtimeStatus | null; controller: RealtimeController }) {
  const { t } = useTranslation("realtime");
  const preferences = useRealtimeSubtitlesPreferences();
  const { start, failed, taskModel } = useSession(controller, status);
  const units = useRealtimeUnits(controller);
  const [asking, setAsking] = useState<"consent" | "replace" | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [fromKey, setFromKey] = useState(false);
  const [remember, setRemember] = useState(false);
  const [allowQuick, setAllowQuick] = useState(false);
  const [pending, setPending] = useState(false);
  const [refused, setRefused] = useState<RealtimeErrorCode | null>(null);
  const phase = status?.phase ?? "idle";
  const idle = phase === "idle", paused = phase === "paused", active = phase === "running" || phase === "reconnecting";
  const { region, engine, display, language, target, acknowledged, capture } = preferences;
  const connection = status?.connections.find(item => item.region === region);
  const configured = connection?.key === "saved" || connection?.key === "session";
  const pretranslate = display !== "source" && preferences.pretranslate;
  const model = display === "source" || engine === "task-model" ? null : engine;
  const missingModel = display !== "source" && engine === "task-model" && !taskModel;

  const run = async (work: () => Promise<unknown>) => {
    if (pending) return;
    setPending(true);
    setRefused(null);
    try { await work(); }
    catch (error) {
      const code = realtimeErrorCodeOf(error);
      // These need more than a passing message.
      if (["permission_denied", "auth", "balance", "access_denied", "model_unavailable", "key_unreadable", "budget_reached", "duration_reached"].includes(code)) setRefused(code); else failed(error);
    } finally { setPending(false); }
  };
  const begin = (byKey = false) => {
    if (!idle || pending) return;
    setFromKey(byKey);
    if (byKey && missingModel) { setRefused("task_model_missing"); return; }
    if (!configured) { setConnecting(true); return; }
    if (parseGlossary(preferences.glossary).issues.some(issue => issue.code === "conflict")) { setRefused("glossary_conflict"); return; }
    if (!acknowledged || preferences.autoSave === null || capture !== "system" || byKey && !preferences.quickStart) {
      setAllowQuick(preferences.quickStart);
      setRemember(!!preferences.autoSave && !!status?.canSaveKey);
      setAsking("consent");
      return;
    }
    if (units.length) { setAsking("replace"); return; }
    void run(start);
  };
  useEffect(() => controller.onPanelKey("start", () => begin(true)));
  const resume = () => void run(() => controller.call("resume", { limits: limitsOf(preferences) }));

  const session = status?.session;
  const input = !idle && session ? session.capture : capture;
  const audioNotice = t(capture === "both" ? "audio.consent_both" : capture === "microphone" ? "audio.consent_mic" : "consent.sound", { region: t(REGION_LABELS[region]) });
  const route = `${t(LANGUAGE_LABELS[(!idle && session?.language) || language])}${(status && !idle ? status.display : display) === "source" ? "" : ` → ${t(LANGUAGE_LABELS[(!idle && session?.target) || target])}`}`;
  const error = refused ?? (paused || idle ? status?.error ?? null : null);
  const notice = error === "capture_failed" && input !== "system"
    ? t("audio.device_error") : error ? t(ERROR_LABELS[error]) : null;
  const hint = phase === "starting" ? t(input === "system" ? "session.starting_hint" : "audio.starting") : paused ? t(PAUSE_LABELS[status?.pauseReason ?? "user"]) : phase === "stopping" ? t("session.stopping_hint")
    : phase === "reconnecting" ? t("session.reconnecting_hint") : status?.standby ? t("session.standby_hint") : active ? null : !configured && status ? t("session.setup_hint") : missingModel ? t("errors.task_model_missing") : capture !== "system" ? audioNotice : t("session.idle_hint", { region: t(REGION_LABELS[region]) });

  return <SmoothCorners radius={16} smoothing={0.72} asChild data-testid="realtime-panel" data-phase={phase} data-standby={status?.standby || undefined} className="flex flex-col gap-3 border bg-card p-3 text-card-foreground">
    <section aria-label={t("title")} className="min-w-0">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2 text-[13.5px] font-semibold">
          <span aria-hidden className={cn("size-2.5 shrink-0 rounded-full transition-colors duration-300", phase === "running" ? status?.standby ? "bg-sky-500" : "bg-emerald-500" : idle ? "bg-muted-foreground/45" : "bg-amber-500", phase === "running" && !status?.standby && "animate-pulse motion-reduce:animate-none")} />
          <span role="status" data-testid="realtime-status" className="truncate">{t(statusLabel(status))}</span>
        </div>
        <p data-testid="realtime-route" className="min-w-0 truncate text-[11px] text-muted-foreground">{input !== "system" && t(AUDIO_LABELS[input]) + " · "}{route}</p>
      </div>

      {idle ? <div className="flex flex-col items-center gap-2 py-4 text-center">
        <Captions aria-hidden className="size-8 text-[var(--tool-text)]" strokeWidth={1.5} />
        <p data-testid="realtime-estimate" className="flex items-center gap-1 text-sm font-medium tabular-nums">
          {t(pretranslate ? "session.base_estimate" : "session.estimate", { price: `¥${hourlyCost(region, model, capture === "both" ? 2 : 1).toFixed(2)}` })}
          <InfoHint>{t(engine === "task-model" && display !== "source" ? "session.estimate_hint_task" : "session.estimate_hint", { date: PRICES_CHECKED })}</InfoHint>
        </p>
      </div> : <Running status={status!} />}

      <div className="text-center text-xs leading-5 text-muted-foreground">
        {status?.session && status.recording !== "off" && status.recording !== "failed" && <p className="text-[11px] leading-5 text-muted-foreground" data-testid="realtime-record-state">
          {t(({ ready: "records.ready", saving: "records.saving", saved: "records.saved" } as const)[status.recording])}
        </p>}
        {status?.session && <SpeakerStatus state={status.speakers} />}
        {hint && <p data-testid="realtime-hint" className="text-pretty">{hint}</p>}
        <DialogTransition transitionKey={notice ?? ""} stageClassName="pt-2 text-left">{notice ? <Notice text={notice} testId="realtime-notice">
          {(error === "permission_denied" || error === "microphone_denied") && isMac() && <Button type="button" size="sm" variant="outline" onClick={() => { controller.call("openPrivacySettings", { microphone: error === "microphone_denied" }).catch(failed); }}>{t("session.open_privacy")}</Button>}
          {(error === "auth" || error === "key_unreadable" || error === "access_denied" || error === "model_unavailable") && idle && <Button type="button" size="sm" variant="outline" onClick={() => setConnecting(true)}>{t("session.setup")}</Button>}
        </Notice> : null}</DialogTransition>
        <DialogTransition transitionKey={status?.translationError ?? ""} stageClassName="pt-2 text-left">{status?.translationError && (idle ? display : status.display) !== "source" ? <Notice testId="realtime-translation-notice" text={t("session.translation_stopped", { reason: t(ERROR_LABELS[status.translationError]) })}>
          {!paused && phase !== "stopping" && status.untranslated > 0 && <Button type="button" size="sm" variant="outline" onClick={() => { controller.call("translate", { unit: null }).catch(failed); }}>{t("cues.retry_all")}</Button>}
        </Notice> : null}</DialogTransition>
      </div>

      <div className="relative flex min-h-10 flex-wrap items-center justify-center gap-2">
        <AnimatePresence initial={false} mode="popLayout">
          {idle && <RowItem key="start"><Button size="lg" className="min-w-40" data-testid="realtime-start" disabled={!status || pending || missingModel} onClick={() => begin()}>
            {pending ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <Captions />}{t(!status || configured ? "session.start" : "session.setup")}</Button></RowItem>}
          {phase === "starting" && <RowItem key="cancel"><Button size="lg" variant="outline" className="min-w-40" data-testid="realtime-cancel" onClick={() => { controller.call("stop", {}).catch(failed); }}>
            <LoaderCircle className="animate-spin motion-reduce:animate-none" />{t("common:action.cancel")}</Button></RowItem>}
          {(active || paused || phase === "stopping") && <RowItem key="pause"><Button size="lg" variant={paused ? undefined : "outline"} data-testid="realtime-pause" disabled={pending || phase === "stopping"} onClick={() => paused ? resume() : void run(() => controller.call("pause", {}))}>
            {paused ? <Play /> : <Pause />}{t(paused ? "session.resume" : "session.pause")}</Button></RowItem>}
          {(active || paused || phase === "stopping") && <RowItem key="stop"><Button size="lg" variant={paused ? "outline" : undefined} data-testid="realtime-stop" disabled={phase === "stopping"} onClick={() => { controller.call("stop", {}).catch(failed); }}>
            {phase === "stopping" ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <Square className="fill-current" />}{t("session.stop")}</Button></RowItem>}
          {status && !idle && <RowItem key="window"><MorphTooltip closeOnClick={false} content={t(status.overlay.locked ? "overlay.unlock" : status.overlay.visible ? "window.hide" : "window.show")}>
            <Button size="icon-lg" variant={status.overlay.visible ? "secondary" : "ghost"} data-testid="realtime-window-toggle" aria-pressed={status.overlay.visible} aria-label={t(status.overlay.locked ? "overlay.unlock" : status.overlay.visible ? "window.hide" : "window.show")}
              onClick={() => { controller.call("setOverlay", status.overlay.locked ? { locked: false } : { visible: !status.overlay.visible }).catch(failed); }}>{status.overlay.locked ? <Lock /> : <AppWindow />}</Button>
          </MorphTooltip></RowItem>}
        </AnimatePresence>
      </div>

      <Dialog open={asking === "consent"} onOpenChange={open => { if (!open) setAsking(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto" showCloseButton={false}>
          <DialogHeader><DialogTitle>{t("consent.title")}</DialogTitle>
            <DialogDescription asChild><div className="space-y-2 text-left">
              <p data-testid="realtime-audio-consent">{audioNotice}</p>
              {capture === "both" && <p className="font-medium text-foreground">{t("audio.both_hint")}</p>}<p>{t("consent.text")}</p>
              {pretranslate && <p>{t("settings.live_hint")}</p>}<p>{t("consent.cost")}</p>
            </div></DialogDescription>
          </DialogHeader>
          {fromKey && capture === "system" && <label className="flex items-start gap-2 rounded-smooth-lg border p-3 text-left">
            <Checkbox className="mt-0.5" data-testid="realtime-allow-quick" checked={allowQuick} onCheckedChange={checked => setAllowQuick(checked === true)} />
            <span className="min-w-0"><span className="block font-medium">{t("keys.quick")}</span>
              <span className="block text-xs leading-5 text-muted-foreground">{t("keys.first_start")}</span>
            </span>
          </label>}
          <label className="flex items-start gap-2 rounded-smooth-lg border p-3 text-left">
            <Checkbox className="mt-0.5" data-testid="realtime-remember" disabled={!status?.canSaveKey} checked={remember} onCheckedChange={checked => setRemember(checked === true)} />
            <span className="min-w-0"><span className="block font-medium">{t("records.autosave")}</span>
              <span className="block text-xs leading-5 text-muted-foreground">{t(status?.canSaveKey ? "records.auto_hint" : "records.no_storage")}</span>
            </span>
          </label>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAsking(null)}>{t("common:action.cancel")}</Button>
            <Button data-testid="realtime-accept" onClick={() => {
              preferences.set({ acknowledged: acknowledged || capture !== "microphone", quickStart: fromKey && capture === "system" ? allowQuick : preferences.quickStart, autoSave: remember && !!status?.canSaveKey });
              setAsking(units.length ? "replace" : null);
              if (!units.length) void run(start);
            }}>{t("consent.confirm")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog open={asking === "replace"} onOpenChange={open => { if (!open) setAsking(null); }} title={t("replace.title")} description={t("records.replacing")} confirmText={t("session.start")} onConfirm={() => { setAsking(null); void run(start); }} />
      {status && <ConnectionDialog open={connecting} onOpenChange={setConnecting} status={status} controller={controller} />}
    </section>
  </SmoothCorners>;
}

function Notice({ text, children, testId }: { text: string; children?: ReactNode; testId: string }) {
  return <div data-testid={testId} role="alert" className="flex flex-wrap items-start gap-2.5 rounded-smooth-lg bg-amber-500/10 p-3">
    <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" /><p className="min-w-48 flex-1">{text}</p>{children}
  </div>;
}

/** The clock, the sound and the bill. */
function Running({ status }: { status: RealtimeStatus }) {
  const { t } = useTranslation("realtime");
  const { usage, latency, session } = status;
  const { confirmed, pending, unknown } = usage.cost, spent = confirmed + pending + unknown;
  // From −60 dB to full, the range in which a voice moves.
  const level = status.level > 0 ? Math.min(1, Math.max(0, 1 + 20 * Math.log10(status.level) / 60)) : 0;
  const seconds = (value: number | null) => value === null ? "—" : t("session.seconds", { value: (value / 1000).toFixed(1) });
  const task = session?.engine === "task-model";
  const facts: { label: string; value: string; hint?: string; testId: string }[] = [
    { testId: "realtime-cost", label: t("stats.cost"), value: formatMoney(spent), hint: [t("stats.cost_hint", { confirmed: formatMoney(confirmed), pending: formatMoney(pending), limit: formatMoney(session?.limits.budget ?? 0) }), unknown > 0 && t("stats.cost_unknown", { unknown: formatMoney(unknown) }), task && (usage.taskModelCost === null ? t("stats.cost_task_unknown") : t("stats.cost_task", { cost: formatMoney(usage.taskModelCost, "$") }))].filter(Boolean).join(" ") },
    { testId: "realtime-sent", label: t("stats.sent"), value: formatClock(usage.sentSeconds * 1000), hint: t(session?.capture === "both" ? "audio.total" : "stats.sent_hint", { billed: formatClock(usage.billedSeconds * 1000) }) + (status.lostMs >= 1000 ? " " + t("stats.lost", { seconds: Math.round(status.lostMs / 1000) }) : "") },
    { testId: "realtime-delay", label: t("stats.delay"), value: `${seconds(latency.speechMs)}${status.display === "source" ? "" : ` / ${seconds(latency.translationMs)}`}`, hint: [
      t("stats.delay_hint"),
      latency.modelMs != null && status.display !== "source" && t("stats.model_time", { ms: latency.modelMs }),
      !!latency.earlyEnds && t("stats.early_ends", { count: latency.earlyEnds }),
    ].filter(Boolean).join(" ") },
    { testId: "realtime-tokens", label: t("stats.translated"), value: t("stats.requests", { count: usage.requests }), hint: t("stats.tokens_hint", { input: usage.inputTokens, output: usage.outputTokens }) },
  ];
  return <div className="flex flex-col items-center gap-3 pt-1">
    <div data-testid="realtime-clock" aria-label={t("session.elapsed")} className="text-4xl font-semibold tabular-nums tracking-tight">{formatClock(status.activeMs)}</div>
    <div className="flex w-full max-w-sm items-center gap-2 text-xs text-muted-foreground"><Volume2 aria-hidden className="size-3.5" />
      <span role="meter" aria-label={t("session.level")} aria-valuemin={0} aria-valuemax={1} aria-valuenow={Number(level.toFixed(2))} className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
        <span className="block h-full origin-left rounded-full bg-[var(--tool-text)] transition-transform duration-300 ease-out" style={{ transform: `scaleX(${level})` }} /></span>
    </div>
    <dl className="grid w-full grid-cols-2 gap-x-4 gap-y-2 rounded-smooth-lg bg-muted/40 px-3 py-2 sm:grid-cols-4">
      {facts.map(fact => <div key={fact.testId} className="min-w-0"><dt className="flex items-center gap-1 text-[11px] text-muted-foreground"><span className="truncate">{fact.label}</span>{fact.hint && <InfoHint>{fact.hint}</InfoHint>}</dt>
        <dd data-testid={fact.testId} className="truncate text-xs font-medium tabular-nums">{fact.value}</dd></div>)}
    </dl>
  </div>;
}
