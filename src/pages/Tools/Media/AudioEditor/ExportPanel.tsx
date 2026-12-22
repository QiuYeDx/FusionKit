import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { Captions, Download, FolderOpen, Play, Shuffle } from "lucide-react";
import type { Draft, Format, Job, OutputAction } from "@/audio-editor/contract";
import { duration, formatTime, length, silent as isSilent } from "@/audio-editor/timeline";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MEDIA_CONVERTER_ROUTE } from "@/constants/router";
import { getStudioTranscriptionController } from "@/services/subtitle-studio/transcription-controller";
import { showToast } from "@/utils/toast";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { DoneMark, JobBar } from "../_shared/controls";
import { isMacRecorder } from "../AudioRecorder/labels";
import { ToolPanel } from "../../_shared/ui/ToolPanel";

export function ExportPanel({ draft, recording, busy, setBusy, stop, directory, setDirectory }: {
  draft: Draft; directory?: string; setDirectory: (path: string) => void; recording: boolean; busy: boolean; setBusy: (busy: boolean) => void; stop: () => void;
}) {
  const { t } = useTranslation("recorder");
  const navigate = useNavigate();
  const api = window.audioEditor!;
  const [job, setJob] = useState<Job | null>(null);
  const [format, setFormat] = useState<Format>("wav");
  const [selection, setSelection] = useState(false);
  const selected = length(draft.edit.selection);
  const range = selected > 0 && selection;
  const silent = isSilent(draft.edit);

  useEffect(() => {
    let live = true;
    let timer: number;
    async function refresh() {
      const value = await api.status().catch(() => ({ progress: 0, failure: true }) as Job);
      if (!live) return;
      setJob(value);
      const running = !!value && !value.output && !value.failure && !value.cancelled;
      setBusy(running);
      if (running) timer = window.setTimeout(refresh, 250);
    }
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [api, busy, setBusy]);

  async function start() {
    stop();
    try {
      await api.exportCopy({ ...draft, selection: range, format });
      setJob({ progress: 0 });
      setBusy(true);
    } catch { showToast(t("editor.exportError"), "error"); }
  }
  async function output(action: OutputAction) {
    stop();
    try {
      const result = await api.output(action);
      if (result.itemId) navigate(MEDIA_CONVERTER_ROUTE, { state: { recordingItemId: result.itemId } });
      if (result.path) {
        const added = await getStudioTranscriptionController().selectMediaFromPaths({ paths: [result.path] });
        if (!added?.matched) { showToast(t("toast.transcribe_busy"), "error"); return; }
        navigate("/tools/subtitle/studio?view=transcription");
      }
    } catch { showToast(t("editor.outputError"), "error"); }
  }

  return <ToolPanel title={t("editor.export")} icon={Download} bodyClassName="p-3"
    actions={busy ? <Button size="sm" variant="outline" className="tabular-nums" data-testid="editor-cancel" onClick={() => void api.cancel()}>{t("editor.cancel")} · {job?.progress}%</Button>
      : <Button size="sm" data-testid="editor-export" disabled={silent} onClick={() => void start()}><Download />{t("editor.export")} · {formatTime(range ? selected : duration(draft.edit.parts))}</Button>}>
    <div className="flex flex-wrap items-center gap-2">
      <Select disabled={busy} value={range ? "selection" : "all"} onValueChange={v => setSelection(v === "selection")}>
        <SelectTrigger size="sm" data-testid="editor-scope" aria-label={t("editor.scope")}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{t("editor.all")}</SelectItem>
          <SelectItem value="selection" disabled={!selected}>{t("editor.only")}</SelectItem>
        </SelectContent>
      </Select>
      <Select disabled={busy || isMacRecorder()} value={format} onValueChange={v => setFormat(v as Format)}>
        <SelectTrigger size="sm" aria-label={t("editor.format")} data-testid="editor-format"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="wav">WAV · 48 kHz</SelectItem>
          <SelectItem value="flac">FLAC · 48 kHz</SelectItem>
          <SelectItem value="mp3">MP3 · 192 kbps</SelectItem>
        </SelectContent>
      </Select>
      <Button size="sm" variant="ghost" disabled={busy} className="min-w-0 max-w-full" title={directory ?? undefined}
        onClick={() => void api.directory().then(value => { if (value) setDirectory(value); }).catch(() => showToast(t("editor.exportError"), "error"))}>
        <FolderOpen /><span className="truncate">{directory ?? t("editor.folder")}</span>
      </Button>
    </div>
    <DialogTransition transitionKey={busy ? "busy" : job?.failure ? "failure" : job?.cancelled ? "cancelled" : job?.output ?? ""} stageClassName="pt-2.5">
      {busy ? <JobBar value={job?.progress ?? 0} label={t("editor.export")} />
        : job?.failure ? <p role="alert" className="text-xs text-destructive">{t("editor.exportError")}</p>
        : job?.cancelled ? <p role="status" className="text-xs text-muted-foreground">{t("editor.cancelled")}</p>
        : job?.output ? <div className="flex flex-wrap items-center gap-1 border-t pt-2.5" data-testid="editor-output">
          <DoneMark /><span className="mr-auto min-w-0 truncate text-xs font-medium" role="status">{job.output}</span>
          <Button size="sm" variant="ghost" disabled={recording} onClick={() => void output("play")}><Play />{t("item.play")}</Button>
          <Button size="sm" variant="ghost" onClick={() => void output("reveal")}><FolderOpen />{t("item.reveal")}</Button>
          <Button size="sm" variant="ghost" data-testid="editor-transcribe" onClick={() => void output("transcribe")}><Captions />{t("item.transcribe")}</Button>
          <Button size="sm" variant="ghost" data-testid="editor-convert" onClick={() => void output("convert")}><Shuffle />{t("item.convert")}</Button>
        </div> : null}
    </DialogTransition>
  </ToolPanel>;
}
