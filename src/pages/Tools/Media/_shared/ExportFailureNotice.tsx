import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { ExportProblem } from "@/media-editing/contract";
import { exportMessage } from "./useExportNotice";

export function ExportFailureNotice({ problem, retry, directory, relink, exact }: {
  problem?: ExportProblem; retry?: () => void; directory: () => void; relink: () => void; exact?: () => void;
}) {
  const { t } = useTranslation("recorder");
  const reason = problem?.reason ?? "unknown";
  const folder = reason === "space" || reason === "directory" || reason === "publish";
  const switchMode = exact && (reason === "encoding" || reason === "verification");
  const canRetry = retry && reason !== "source" && reason !== "published" && reason !== "size" && reason !== "limit" && !switchMode;
  return <div role="alert" className="flex flex-wrap items-center gap-2 text-xs" data-testid="export-problem" data-reason={reason}>
    <span className="min-w-0 flex-[1_1_16rem] text-destructive">
      {reason !== "published" && <strong>{t("editor.export_failed")} · </strong>}{exportMessage(t, problem)}
    </span>
    {folder && <Button size="sm" variant="outline" data-testid="export-change-folder" onClick={directory}>{t("export.directory")}</Button>}
    {reason === "limit" && <Button size="sm" variant="outline" onClick={() => (document.getElementById("trim-limit-mb") ?? document.getElementById("trim-quality") ?? document.querySelector<HTMLElement>('[data-testid="trim-exact"]'))?.focus()}>{t("cutLimit.adjust")}</Button>}
    {reason === "source" && <Button size="sm" variant="outline" data-testid="export-relink" onClick={relink}>{t("editor.relink")}</Button>}
    {switchMode && <Button size="sm" variant="outline" data-testid="export-exact" onClick={exact}>{t("trim.useExact")}</Button>}
    {canRetry && <Button size="sm" variant="outline" data-testid="export-retry" onClick={retry}>{t("export.retry")}</Button>}
  </div>;
}
