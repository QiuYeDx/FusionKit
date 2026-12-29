import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Captions, LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { ExportBatch, ExportTranscriptionApi } from "@/media-editing/contract";
import { ExportTransfer } from "@/media-editing/transcription-transfer";
import { getStudioTranscriptionController } from "@/services/subtitle-studio/transcription-controller";
import { Button } from "@/components/ui/button";
import { showToast } from "@/utils/toast";

type Tool = "audio" | "video";
const transfers = new Map<string, ExportTransfer>();

/** The editor and history may show the same batch. They share admission progress. */
export function ExportTranscription({ tool, batch, api, stop }: {
  tool: Tool; batch: ExportBatch; api: ExportTranscriptionApi; stop: () => void;
}) {
  const { t } = useTranslation("recorder");
  const navigate = useNavigate();
  const key = tool + "/" + batch.id;
  const [transfer] = useState(() => transfers.get(key) ?? new ExportTransfer(batch));
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    transfers.set(key, transfer);
    if (transfers.size > 40) transfers.delete(transfers.keys().next().value!);
    return () => { live.current = false; };
  }, [key, transfer]);
  const state = useSyncExternalStore(transfer.subscribe, transfer.getState);
  const { added, existing, failed, pending, busy, blocked } = state;
  const complete = !pending && !failed;
  const summary = t("transfer.summary", { added, existing, failed, pending });
  const open = () => navigate("/tools/subtitle/studio?view=transcription");
  async function send() {
    stop();
    const current = () => live.current && transfers.get(key) === transfer;
    const result = await transfer.send(api, getStudioTranscriptionController(), current);
    if (!current() || !result || result.failed || result.pending) return;
    if (batch.count > 1 || result.existing) showToast(t("transfer.summary", { ...result }), "success");
    // A later visit may follow a submission or removal. Only unfinished batches need a continuation.
    transfers.delete(key);
    open();
  }
  return <>
    <Button size="sm" variant="ghost" data-testid={tool === "audio" ? "editor-transcribe" : "trim-output-transcribe"}
      disabled={busy} onClick={() => complete ? open() : void send()}>
      {busy ? <LoaderCircle className="animate-spin" /> : <Captions />}
      {busy ? t("transfer.progress", { done: added + existing + failed, total: batch.count })
        : complete ? t("transfer.view") : pending < batch.count ? t("transfer.resume") : t("item.transcribe")}
    </Button>
    {!busy && !complete && (blocked || pending < batch.count) && <div role="status" data-testid="transfer-status" className="flex w-full flex-wrap items-center gap-2 text-xs">
      <span>{summary}</span>
      <span className="text-muted-foreground">{blocked === "full" ? t("transfer.full") : blocked === "busy" ? t("toast.transcribe_busy")
        : blocked === "changed" ? t("editor.outputError") : t("transfer.failed")}</span>
      <Button variant="outline" size="sm" onClick={open}>{t("transfer.view")}</Button>
    </div>}
  </>;
}
