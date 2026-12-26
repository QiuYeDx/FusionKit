import { useEffect, useRef } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { toast } from "@/utils/toast";
import type { ExportProblem } from "@/media-editing/contract";

export type ExportState = { running: boolean; files?: string[]; failure?: boolean; problem?: ExportProblem };

/** The notice on another page should explain the same failure as the export panel. */
export function exportMessage(t: TFunction<"recorder">, problem?: ExportProblem) {
  const message = {
    source: t("export.sourceChanged"), space: t("export.noSpace"), directory: t("export.unwritable"),
    size: t("export.tooLarge"), runtime: t("export.runtime"), encoding: t("export.encoding"),
    verification: t("export.verification"), publish: t("export.publish"), published: t("export.published"),
    unknown: t("export.unknown"),
  }[problem?.reason ?? "unknown"];
  return problem?.piece ? `${t("export.piece", { number: problem.piece })} · ${message}` : message;
}

/** The watches of the pages that were left while they saved, by route. */
const watches = new Map<string, () => void>();

/** Saving goes on when the page is left; this says how it ended, wherever the user is by then. */
export function useExportNotice(route: string, busy: boolean, status: () => Promise<ExportState | null>) {
  const { t } = useTranslation("recorder");
  const navigate = useNavigate();
  const latest = useRef({ busy, status, t, navigate });
  latest.current = { busy, status, t, navigate };
  useEffect(() => {
    // Back on the page, which shows it itself.
    watches.get(route)?.();
    return () => {
      const { busy, status, t, navigate } = latest.current;
      if (!busy) return;
      let timer: number | undefined;
      const stop = () => { window.clearInterval(timer); watches.delete(route); };
      timer = window.setInterval(() => void status().then(job => {
        if (watches.get(route) !== stop || job?.running) return;
        stop();
        const action = { label: t("editor.export_view"), onClick: () => navigate(route) };
        if (job?.failure) toast.error(t("editor.export_failed"), { description: exportMessage(t, job.problem), action, duration: 8000 });
        else if (job?.files?.length) toast.success(t("editor.export_done"), { description: job.files[0], action, duration: 8000 });
      }, stop), 1000);
      watches.set(route, stop);
    };
  }, [route]);
}
