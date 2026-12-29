import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { Download, FolderOpen, Play, Shuffle } from "lucide-react";
import { SCOPES, type Draft, type Format, type Job, type OutputAction } from "@/audio-editor/contract";
import { clips, formatTime, length, setName, slice, silent as isSilent, type Edit } from "@/audio-editor/timeline";
import { savedLength } from "@/media-editing/pace";
import { exportMix, scopeIssue } from "@/media-editing/export-plan";
import { ExportScopeNotice, focusEditorControl, useExportScope } from "../_shared/ExportScopeNotice";
import { ExportFailureNotice } from "../_shared/ExportFailureNotice";
import { BITRATES_KBPS, DEFAULT_BITRATE_KBPS, isLossyFormat, RECORDING_FORMATS } from "@/audio-recorder/contract";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AUDIO_EDITOR_ROUTE, MEDIA_CONVERTER_ROUTE } from "@/constants/router";
import { useExportNotice } from "../_shared/useExportNotice";
import { useResultView } from "../_shared/ExportResults";
import { ExportTranscription } from "../_shared/ExportTranscription";
import { showToast } from "@/utils/toast";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { DoneMark, JobBar } from "../_shared/controls";
import { EXPORT_PANEL } from "../_shared/ExportJump";
import { useOutputName, ExportPreview } from "../_shared/ExportPreview";
import { PieceNames } from "../_shared/PieceNames";
import { RECORDING_FORMAT_SHORT_NAMES } from "../AudioRecorder/labels";
import { ToolPanel } from "../../_shared/ui/ToolPanel";

const STORED = "fusionkit-audio-editor-export";
/** The format used last; a file is seldom the only one of its kind. */
function lastOutput(): { format: Format; bitrate: number } {
  try {
    const { format, bitrate } = JSON.parse(localStorage.getItem(STORED) ?? "");
    if (RECORDING_FORMATS.includes(format) && BITRATES_KBPS.includes(bitrate)) return { format, bitrate };
  } catch { /* Nothing stored, or not ours. */ }
  return { format: "wav", bitrate: DEFAULT_BITRATE_KBPS };
}

export function ExportPanel({ name, commit, draft, recording, busy, setBusy, stop, directory, setDirectory, stemFrames, restoreMix, relink }: {
  relink: () => void;
  stemFrames?: Record<"input" | "system", number>; restoreMix?: () => void;
  name: string; commit: (edit: Edit) => void; draft: Draft; directory?: string; setDirectory: (path: string) => void; recording: boolean; busy: boolean; setBusy: (busy: boolean) => void; stop: () => void;
}) {
  const { t } = useTranslation("recorder");
  const navigate = useNavigate();
  const api = window.audioEditor!;
  const viewResults = useResultView("audio", stop);
  const [job, setJob] = useState<Job | null>(null);
  const [{ format, bitrate }, setOutput] = useState(lastOutput);
  const [scope, setScope] = useExportScope("audio", draft.id);
  const selected = length(draft.edit.selection);
  const { parts, glue, names, speed, paces } = draft.edit;
  const pieces = useMemo(() => clips({ parts, glue, names }), [parts, glue, names]);
  const invalid = scopeIssue(scope, draft.edit.selection, pieces.length);
  const mix = useMemo(() => exportMix(draft.edit, scope === "selection", stemFrames), [draft.edit, scope, stemFrames]);
  const { start: from, end: to } = draft.edit.selection;
  const saved = useMemo(() => savedLength(scope === "selection" ? slice(parts, from, to) : parts, { speed, paces }), [scope, parts, from, to, speed, paces]);
  const outputName = useOutputName("audio", name, format, scope, scope === "clips" ? pieces.length : 1);
  const choose = (next: { format: Format; bitrate: number }) => {
    setOutput(next);
    try { localStorage.setItem(STORED, JSON.stringify(next)); } catch { /* Only a convenience. */ }
  };
  const silent = isSilent(draft.edit) || mix?.route === "none";

  useEffect(() => {
    let live = true;
    let timer: number;
    async function refresh() {
      const value = await api.status().catch(() => ({ progress: 0, failure: true }) as Job);
      if (!live) return;
      setJob(value);
      const running = !!value && !value.files && !value.failure && !value.cancelled;
      setBusy(running);
      if (running) timer = window.setTimeout(refresh, 250);
    }
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [api, busy, setBusy]);

  const trackExport = useExportNotice(AUDIO_EDITOR_ROUTE, api, job, busy);

  const chooseDirectory = () => void api.directory().then(value => { if (value) setDirectory(value); })
    .catch(() => showToast(t("export.unwritable"), "error"));
  async function start() {
    if (invalid || silent || busy) return;
    stop();
    try {
      const id = await api.exportCopy({ ...draft, scope, format, bitrate, outputName: outputName.request });
      trackExport(id);
      setJob({ id, progress: 0 });
      setBusy(true);
    } catch { showToast(t("export.unknown"), "error"); }
  }
  async function output(action: OutputAction) {
    stop();
    try {
      const result = await api.output(action);
      if (result.itemId) navigate(MEDIA_CONVERTER_ROUTE, { state: { recordingItemId: result.itemId } });
    } catch { showToast(t("editor.outputError"), "error"); }
  }

  return <ToolPanel id={EXPORT_PANEL} title={t("editor.export")} icon={Download} bodyClassName="p-3"
    actions={busy ? <Button size="sm" variant="outline" className="tabular-nums" data-testid="editor-cancel" onClick={() => void api.cancel()}>{t("editor.cancel")} · {job?.progress}%</Button>
      : <Button size="sm" data-testid="editor-export" disabled={silent || !!invalid} onClick={() => void start()}><Download />{invalid ? t("editor.export") : scope === "clips" ? t("editor.export_pieces", { count: pieces.length }) : <>{t("editor.export")} · {formatTime(saved)}</>}</Button>}>
    {invalid && !busy && <ExportScopeNotice issue={invalid} reset={() => setScope("all")} />}
    {mix && !invalid && !busy && <div role="status" data-testid="editor-export-mix" data-route={mix.route} className="mb-2 flex flex-wrap items-center gap-2 text-xs">
      <span className={mix.route === "both" ? "text-muted-foreground" : "font-medium text-amber-700 dark:text-amber-400"}>
        {mix.route === "both" ? t("export.both") : mix.route === "system" ? t("export.system") : mix.route === "input" ? t("export.input") : t("export.none")}
      </span>
      {mix.partial && <span className="text-muted-foreground">{t("export.partial")}</span>}
      {restoreMix ? <Button size="sm" variant="outline" data-testid="editor-restore-mix" onClick={restoreMix}>{t("export.restoreMix")}</Button>
        : (mix.route !== "both" || mix.partial) && <Button size="sm" variant="outline" onClick={() => focusEditorControl("#editor-stem-mixer button")}>{t("export.checkMix")}</Button>}
    </div>}
    <div className="flex flex-wrap items-center gap-2">
      <Select disabled={busy} value={scope} onValueChange={v => setScope(SCOPES.find(s => s === v)!)}>
        <SelectTrigger size="sm" data-testid="editor-scope" aria-label={t("editor.scope")}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{t("editor.all")}</SelectItem>
          <SelectItem value="selection" disabled={!selected}>{t("editor.only")}</SelectItem>
          <SelectItem value="clips" disabled={pieces.length < 2}>{t("editor.pieces")}</SelectItem>
        </SelectContent>
      </Select>
      <Select disabled={busy} value={format} onValueChange={v => choose({ format: v as Format, bitrate })}>
        <SelectTrigger size="sm" aria-label={t("editor.format")} data-testid="editor-format"><SelectValue /></SelectTrigger>
        <SelectContent>
          {(["wav", "flac", "mp3", "m4a", "opus"] as const).map(value => <SelectItem key={value} value={value}>{RECORDING_FORMAT_SHORT_NAMES[value]}{!isLossyFormat(value) && <span className="text-muted-foreground">{t("spec.lossless")}</span>}</SelectItem>)}
        </SelectContent>
      </Select>
      {isLossyFormat(format) && <Select disabled={busy} value={String(bitrate)} onValueChange={v => choose({ format, bitrate: +v })}>
        <SelectTrigger size="sm" aria-label={t("settings.quality_label")} data-testid="editor-bitrate"><SelectValue /></SelectTrigger>
        <SelectContent>{BITRATES_KBPS.map(kbps => <SelectItem key={kbps} value={String(kbps)}>{t("settings.quality_option", { kbps })}</SelectItem>)}</SelectContent>
      </Select>}
      <Button size="sm" variant="ghost" data-testid="editor-directory" disabled={busy} className="min-w-0 max-w-full" title={directory ?? undefined}
        onClick={chooseDirectory}>
        <FolderOpen /><span className="truncate">{directory ?? t("editor.folder")}</span>
      </Button>
    </div>
    {!invalid && <ExportPreview name={outputName} scope={t(scope === "all" ? "editor.all" : scope === "selection" ? "editor.only" : "editor.pieces")} saved={saved} busy={busy} />}
    <DialogTransition transitionKey={scope === "clips" && !invalid ? "pieces" : ""} stageClassName="pt-2.5">
      {scope === "clips" && !invalid && <PieceNames pieces={pieces} stem={outputName.stem} extension={format} lengthOf={clip => savedLength(slice(parts, clip.start, clip.end), draft.edit)} disabled={busy} onChange={(clip, text) => commit(setName(draft.edit, clip, text))} />}
    </DialogTransition>
    <DialogTransition transitionKey={busy ? "busy" : job?.failure ? "failure" : job?.cancelled ? "cancelled" : job?.files?.join() ?? ""} stageClassName="pt-2.5">
      {busy ? <JobBar value={job?.progress ?? 0} label={t("editor.export")} />
        : job?.failure ? <ExportFailureNotice problem={job.problem} directory={chooseDirectory} retry={invalid || silent ? undefined : start}
          relink={() => { stop(); void api.save(draft).then(relink).catch(() => showToast(t("editor.saveError"), "error")); }} />
        : job?.cancelled ? <p role="status" className="text-xs text-muted-foreground">{t("editor.cancelled")}</p>
        : job?.files ? <div className="flex flex-wrap items-center gap-1 border-t pt-2.5" data-testid="editor-output">
          <DoneMark /><span className="mr-auto min-w-0 truncate text-xs font-medium" role="status" title={job.files.join("\n")}>{job.files.length > 1 ? t("editor.saved_pieces", { count: job.files.length }) : job.files[0]}</span>
          {job.files.length === 1 && <Button size="sm" variant="ghost" disabled={recording} onClick={() => void output("play")}><Play />{t("item.play")}</Button>}
          <Button size="sm" variant="ghost" onClick={() => void output("reveal")}><FolderOpen />{t("item.reveal")}</Button>
          {job.id && <Button variant="ghost" size="sm" data-testid="view-export" onClick={() => viewResults(job.id!)}>{t("results.view")}</Button>}
          {job.transcription && <ExportTranscription key={job.transcription.id} tool="audio" batch={job.transcription} api={api} stop={stop} />}
          <Button size="sm" variant="ghost" data-testid="editor-convert" onClick={() => void output("convert")}><Shuffle />{t("item.convert")}</Button>
        </div> : null}
    </DialogTransition>
  </ToolPanel>;
}
