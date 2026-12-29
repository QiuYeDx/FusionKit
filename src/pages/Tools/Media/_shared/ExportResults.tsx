import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { Files, FolderOpen, LoaderCircle, Play, Shrink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MEDIA_CONVERTER_ROUTE } from "@/constants/router";
import type { ExportAction, ExportFile, ExportHistoryApi, ExportRecord } from "@/media-editing/contract";
import { useCaptureActive } from "@/services/audio-recorder/controller";
import { useMediaConverterPreferences } from "@/store/tools/media/useMediaConverterPreferences";
import { showToast } from "@/utils/toast";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";
import { ExportTranscription } from "./ExportTranscription";
import { exportMessage } from "./useExportNotice";

type Tool = "audio" | "video";
const results = "fusionkit:export-results:";
const pause = "fusionkit:pause-editor:";
export function useResultView(tool: Tool, stop: () => void) {
  const latest = useRef(stop);
  latest.current = stop;
  useEffect(() => {
    const pauseNow = () => latest.current();
    window.addEventListener(pause + tool, pauseNow);
    return () => window.removeEventListener(pause + tool, pauseNow);
  }, [tool]);
  return (id: string) => window.dispatchEvent(new CustomEvent(results + tool, { detail: id }));
}

function useFileAction(api: ExportHistoryApi, tool: Tool, refresh?: () => void) {
  const navigate = useNavigate();
  const { t } = useTranslation("recorder");
  const [pending, setPending] = useState(false);
  const current = useRef(false);
  useEffect(() => { current.current = true; return () => { current.current = false; }; }, []);
  async function act(request: ExportAction) {
    if (pending) return;
    setPending(true);
    try {
      const result = await api.exportFile(request);
      if (current.current && result.itemId) {
        if (tool === "video") useMediaConverterPreferences.getState().setTask("compress");
        if (result.duplicate) showToast(t("results.duplicate"));
        navigate(MEDIA_CONVERTER_ROUTE, { state: { recordingItemId: result.itemId } });
      }
    } catch {
      if (current.current) {
        refresh?.(); // The main process may have just marked a moved or replaced file unverified.
        showToast(t("editor.outputError"), "error");
      }
    }
    finally { if (current.current) setPending(false); }
  }
  return { pending, act };
}

export function CompressResult({ id, api, stop }: { id: string; api: ExportHistoryApi; stop: () => void }) {
  const { t } = useTranslation("recorder");
  const { pending, act } = useFileAction(api, "video");
  return <div className="flex w-full flex-wrap items-center gap-2 text-xs">
    <Button variant="outline" size="sm" disabled={pending} data-testid="trim-compress" onClick={() => {
      stop(); void act({ id, index: 0, action: "convert" });
    }}><Shrink />{t("results.compress")}</Button>
    <span className="text-muted-foreground">{t("results.encodeAgain")}</span>
  </div>;
}

function Batch({ record, api, tool, refresh }: { record: ExportRecord; api: ExportHistoryApi; tool: Tool; refresh: () => void }) {
  const { t } = useTranslation("recorder");
  const recording = useCaptureActive();
  const { pending, act } = useFileAction(api, tool, refresh);
  const groups = new Map<number, ExportFile[]>();
  for (const file of record.files) {
    if (!groups.has(file.group)) groups.set(file.group, []);
    groups.get(file.group)!.push(file);
  }
  const label = { saved: t("results.saved"), withdrawn: t("results.removed"), unverified: t("results.unknown") };
  return <>
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="font-mono text-muted-foreground">#{record.id.slice(0, 8)}</span>
      {record.problem ? <p className="text-destructive">{exportMessage(t, record.problem)}</p>
        : record.status === "cancelled" ? <span>{t("editor.cancelled")}</span>
        : record.status === "running" ? <LoaderCircle className="size-4 animate-spin" /> : <span>{t("editor.export_done")}</span>}
      {record.transcription && <ExportTranscription key={record.id} batch={record.transcription} api={api} tool={tool} stop={() => undefined} />}
    </div>
    {tool === "video" && record.files.some(file => file.kind === "video" && file.state === "saved") &&
      <p className="text-xs text-muted-foreground">{t("results.encodeAgain")}</p>}
    {groups.size > 0 && <ol data-testid="export-groups" className="max-h-[48vh] divide-y overflow-y-auto rounded-lg border px-3 text-xs">
      {[...groups].map(([group, files]) => <li key={group} className="py-2">
        {files.map(({ index, kind, name, state }) => <div key={index} data-testid="export-result-file" data-state={state} className="flex min-w-0 items-center gap-2 py-0.5">
          <span className="min-w-0 flex-1 truncate" title={name}>{name}</span>
          <span className="text-muted-foreground">{label[state]}</span>
          {state === "saved" && <>
            <StudioIconButton label={t("item.reveal") + " · " + name} disabled={pending} data-testid="export-result-reveal"
              onClick={() => void act({ id: record.id, index, action: "reveal" })}><FolderOpen /></StudioIconButton>
            {kind !== "srt" && <StudioIconButton label={t("item.play") + " · " + name} data-testid="export-result-play" disabled={pending || recording}
              onClick={() => void act({ id: record.id, index, action: "play" })}><Play /></StudioIconButton>}
            {(kind === "video" || kind === "audio") && <Button size="xs" variant="outline" data-testid="export-result-convert" disabled={pending}
              onClick={() => void act({ id: record.id, index, action: "convert" })}>{t(kind === "video" ? "results.compress" : "results.convert")}</Button>}
          </>}
        </div>)}
      </li>)}
    </ol>}
  </>;
}

export function ExportResults({ api, tool }: { api: ExportHistoryApi; tool: Tool }) {
  const { t, i18n } = useTranslation("recorder");
  const location = useLocation();
  const [records, setRecords] = useState<ExportRecord[]>([]);
  const [open, setOpen] = useState(false);
  const [id, select] = useState<string>();
  const [error, setError] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [revision, refresh] = useState(0);
  const show = useCallback((which?: string) => {
    window.dispatchEvent(new Event(pause + tool));
    setLoaded(false); setError(false); select(which); setOpen(true); refresh(n => n + 1);
  }, [tool]);
  useEffect(() => {
    const handle = (event: Event) => show((event as CustomEvent<string>).detail);
    window.addEventListener(results + tool, handle);
    return () => window.removeEventListener(results + tool, handle);
  }, [tool, show]);
  useEffect(() => {
    if (typeof location.state?.exportId === "string") show(location.state.exportId);
  }, [location.key, show]);
  useEffect(() => {
    if (!open) return;
    let live = true, timer: number;
    const refresh = () => void api.exports().then(entries => {
      if (!live) return;
      setRecords(entries); setLoaded(true);
      if (entries.some(r => r.status === "running")) timer = window.setTimeout(refresh, 1000);
    }, () => { if (live) setError(true); });
    refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [api, open, revision]);
  const record = id ? records.find(row => row.id === id) : records[0];
  return <>
    <Button variant="ghost" size="sm" data-testid="export-history" onClick={() => show()}><Files />{t("results.title")}</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[90vh] gap-3 overflow-y-auto sm:max-w-2xl" data-testid="export-results">
        <DialogHeader>
          <DialogTitle className="text-sm">{t("results.title")}</DialogTitle>
          <DialogDescription className="text-xs">{t("results.hint")}</DialogDescription>
        </DialogHeader>
        {error ? <p role="alert">{t("editor.outputError")}</p> : !loaded ? <LoaderCircle className="size-4 animate-spin" /> : <>
          {!!records.length && <Select value={record?.id ?? ""} onValueChange={select}>
            <SelectTrigger className="w-full min-w-0 text-xs" aria-label={t("results.title")}><SelectValue placeholder={t("results.title")} /></SelectTrigger>
            <SelectContent>{records.map(r => <SelectItem key={r.id} value={r.id}>
              {new Date(r.created).toLocaleString(i18n.language)} · {r.source} · #{r.id.slice(0, 8)}
            </SelectItem>)}</SelectContent>
          </Select>}
          {record ? <Batch key={record.id} record={record} api={api} tool={tool} refresh={() => refresh(n => n + 1)} /> :
            <div className="text-xs text-muted-foreground">{t(id ? "results.expired" : "results.empty")}</div>}
        </>}
      </DialogContent>
    </Dialog>
  </>;
}
