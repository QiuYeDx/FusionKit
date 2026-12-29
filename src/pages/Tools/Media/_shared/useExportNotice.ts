import { useEffect, useRef } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { toast } from "@/utils/toast";
import type { ExportHistoryApi, ExportProblem } from "@/media-editing/contract";

/** The notice on another page should explain the same failure as the export panel. */
export function exportMessage(t: TFunction<"recorder">, problem?: ExportProblem) {
  const message = {
    source: t("export.sourceChanged"), space: t("export.noSpace"), directory: t("export.unwritable"),
    size: t("export.tooLarge"), limit: t("cutLimit.over"), runtime: t("export.runtime"), encoding: t("export.encoding"),
    verification: t("export.verification"), publish: t("export.publish"), published: t("export.published"),
    unknown: t("export.unknown"),
  }[problem?.reason ?? "unknown"];
  return [problem?.piece && t("export.piece", { number: problem.piece }), message,
    problem?.withdrawn && t("results.withdrawn", { amount: problem.withdrawn }),
    problem?.unverified && t("results.unverified", { amount: problem.unverified })].filter(Boolean).join(" · ");
}

/** Watch one exact batch. A later export can neither redirect nor dismiss its notification. */
const watches = new Map<string, () => void>();

export function useExportNotice(route: string, api: ExportHistoryApi, job: { id?: string } | null, busy: boolean) {
  const { t } = useTranslation("recorder");
  const navigate = useNavigate();
  const mounted = useRef(false);
  const active = useRef<string | undefined>(undefined);
  const latest = useRef({ api, navigate, t });
  latest.current = { api, navigate, t };

  function watch(id: string) {
    if (watches.has(id)) return;
    const { api, navigate, t } = latest.current;
    let timer: number;
    const stop = () => {
      clearTimeout(timer);
      if (watches.get(id) === stop) watches.delete(id);
    };
    const poll = () => void api.exports(id).then(([record]) => {
      if (watches.get(id) !== stop) return;
      if (record?.status === "running") { timer = window.setTimeout(poll, 1000); return; }
      stop();
      if (!record) return;
      const action = { label: t("editor.export_view"), onClick: () => navigate(route, { state: { exportId: id } }) };
      if (record.status === "failed") toast.error(t("editor.export_failed"), { description: exportMessage(t, record.problem), action, duration: 8000 });
      else if (record.status === "saved") toast.success(t("editor.export_done"), { description: record.files[0]?.name, action, duration: 8000 });
    }, stop);
    watches.set(id, stop);
    timer = window.setTimeout(poll, 500);
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (active.current) watch(active.current);
    };
  }, [route]);
  useEffect(() => {
    if (job?.id) {
      watches.get(job.id)?.();
      active.current = busy ? job.id : undefined;
    } else if (!busy) active.current = undefined;
  }, [job?.id, busy]);
  return (id: string) => {
    if (mounted.current) active.current = id;
    else watch(id); // The user may have left before the start request returned.
  };
}
