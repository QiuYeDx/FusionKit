import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { formatTime } from "@/audio-editor/timeline";
import { exportStem } from "@/media-editing/names";

/** A single export may override its name. Never apply that override to a group. */
export function useOutputName(tool: "audio" | "video", source: string, extension: string, scope: string, count: number, favorite?: string) {
  const [custom, update] = useState<{ key: string; value: string }>();
  const key = JSON.stringify([source, scope, favorite]);
  const value = count === 1 && custom?.key === key ? custom.value : "";
  const request = count === 1 ? value || favorite : undefined;
  const stem = exportStem(source, tool, extension, request);
  return { value, stem, request, extension, count, set: (text: string) => update({ key, value: text }) };
}

export function ExportPreview({ name, scope, saved, srt, expanded, busy }: {
  name: ReturnType<typeof useOutputName>; scope: string; saved: number; srt?: number; expanded?: number; busy: boolean;
}) {
  const { t } = useTranslation("recorder");
  const { extension, count, value, stem } = name;
  const file = stem + "." + extension;
  return <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-xs" data-testid="export-preview">
    <span className="inline-flex flex-wrap gap-x-1.5 font-medium tabular-nums">
      {scope} · {formatTime(saved)} · {count > 1 && count + " × "}{extension.toUpperCase()}
      {srt !== undefined && <span>· {srt} × SRT</span>}
      {!!expanded && <span className="text-amber-700 dark:text-amber-400">· {t("boundary.summary", { amount: expanded })}</span>}
    </span>
    {count === 1 && <>
      <Input className="h-7 w-44 text-xs md:text-xs" aria-label={t("results.name")} placeholder={t("results.name")}
        data-testid="export-name" disabled={busy} maxLength={180} value={value} onChange={e => name.set(e.target.value)} />
      <span title={file} data-testid="export-planned-name" className="min-w-0 flex-1 truncate text-muted-foreground">{file}</span>
    </>}
  </div>;
}
