import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { roles, type RecorderSnapshot, type StorageBudget } from "@/audio-recorder/contract";
import { recordingTime, signalSeen, type InputCheck, type RecorderAlert } from "@/audio-recorder/monitor";
import type { RecorderController } from "@/services/audio-recorder/controller";
import { useAudioRecorderPreferences } from "@/store/tools/media/useAudioRecorderPreferences";
import { formatClock } from "./clock";

export function alertText(t: TFunction<"recorder">, issue: RecorderAlert) {
  const source = t(issue.role === "system" ? "input.system" : "input.source");
  const args = { source, seconds: issue.seconds };
  return issue.kind === "clipped" ? t("monitor.clipped", args)
    : issue.kind === "missing" ? t("monitor.missing", args) : t("monitor.quiet", args);
}

export function CheckSummary({ check }: { check: InputCheck }) {
  const { t } = useTranslation("recorder");
  return <span data-testid="dual-check-result" role="status" className="flex flex-wrap justify-center gap-x-3 gap-y-1 text-xs">
    {roles.map((role, index) => <span key={role}>
      {t(role === "system" ? "input.system" : "input.source")} · {check.missing & (1 << index)
        ? t("dual.lost") : signalSeen(check[role]) ? t("monitor.signal", { db: (20 * Math.log10(check[role])).toFixed(1) }) : t("monitor.noSignal")}
    </span>)}
    {check.clipped && <span className="text-amber-700 dark:text-amber-400">{t("editor.clipping")}</span>}
  </span>;
}

export function DurationEstimate({ controller, snapshot }: { controller: RecorderController; snapshot: RecorderSnapshot }) {
  const { t } = useTranslation("recorder");
  const settings = useAudioRecorderPreferences();
  const [budget, setBudget] = useState<StorageBudget | null | undefined>();
  useEffect(() => {
    let live = true;
    const refresh = () => void controller.storageBudget().then(value => { if (live) setBudget(value); }, () => { if (live) setBudget(null); });
    refresh();
    const timer = window.setInterval(refresh, 30000);
    return () => { live = false; clearInterval(timer); };
  }, [controller, snapshot.revision]);
  const { seconds, perFile } = recordingTime(budget ?? null, { ...settings, mix: settings.dual ? settings.mix : undefined });
  return <p data-testid="recorder-estimate" className="text-xs tabular-nums text-muted-foreground">
    {budget !== undefined && (seconds === null ? t("monitor.unknown") : t("monitor.estimate", { time: formatClock(seconds * 1000) }))}
    {budget !== undefined && " · "}{t("monitor.perFile", { time: formatClock(perFile * 1000) })}
  </p>;
}
