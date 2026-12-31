import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Captions, ChevronRight, Copy, Download, FileText, History, Save, Trash2 } from "lucide-react";
import ConfirmDialog from "@/components/ConfirmDialog";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { MorphTooltip } from "@/components/qiuye-ui/morph-tooltip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { DISPLAY_MODES, type DisplayMode, type RealtimeStatus } from "@/realtime-subtitles/contract";
import { EXPORT_FORMATS } from "@/realtime-subtitles/export";
import { speakerLabel, withSpeaker } from "@/realtime-subtitles/speakers";
import { DOCUMENT_FORMATS, timeLabel, transcriptSchema, type RecordInfo, type Transcript } from "@/realtime-subtitles/transcript";
import { realtimeErrorCodeOf, type RealtimeController } from "@/services/realtime-subtitles/controller";
import { showToast } from "@/utils/toast";
import { ToolRadioButtonGroup } from "../../_shared/ui/ToolRadioButtonGroup";
import { DISPLAY_LABELS, ERROR_LABELS, LANGUAGE_LABELS } from "./labels";
import { NotesButton } from "./NotesDialog";
import { SpeakerTag, useSpeakerFilter } from "./Speakers";

interface Props { controller: RealtimeController; status: RealtimeStatus | null }

export function ExportMenu({ controller, display, disabled, record, studio, filtered }: {
  controller: RealtimeController; display: DisplayMode; disabled?: boolean; record?: RecordInfo; studio?: () => void; filtered?: boolean;
}) {
  const { t } = useTranslation("realtime");
  const [writing, setWriting] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (record) return;
    return controller.onPanelKey("export", () => {
      if (disabled || writing) { showToast(t("errors.nothing_to_export"), "warning"); return; }
      setOpen(true);
    });
  }, [record, controller, disabled, writing, t]);
  const save = async (format: typeof EXPORT_FORMATS[number] | typeof DOCUMENT_FORMATS[number]) => {
    if (writing) return;
    setWriting(true);
    try {
      const saved = await controller.call("exportSubtitles", {
        format, content: display, name: t("title"),
        record: record && { recordId: record.id, updatedAt: record.updatedAt },
      });
      if (saved) showToast(t("cues.exported", { name: saved.fileName }), "success", {
        description: saved.missing ? t("cues.export_missing", { count: saved.missing }) : undefined,
        action: { label: t("common:action.open_file_location"), onClick: () => { void window.ipcRenderer.invoke("show-item-in-folder", saved.path); } },
      });
    } catch (error) { showToast(t(ERROR_LABELS[realtimeErrorCodeOf(error)]), "error"); }
    finally { setWriting(false); }
  };
  const prefix = record ? "record" : "realtime";
  return <DropdownMenu open={open} onOpenChange={setOpen}>
    <MorphTooltip content={t("cues.export")}><DropdownMenuTrigger asChild><Button type="button" size="icon-sm" variant="ghost" data-testid={prefix + "-export"} aria-label={t("cues.export")} disabled={disabled || writing}><Download /></Button></DropdownMenuTrigger></MorphTooltip>
    <DropdownMenuContent align="end" className="max-h-[min(28rem,var(--radix-dropdown-menu-content-available-height))] min-w-48">
      {filtered && <DropdownMenuLabel className="max-w-64 text-xs font-normal text-muted-foreground">{t("records.export_all")}</DropdownMenuLabel>}
      {[EXPORT_FORMATS, DOCUMENT_FORMATS].map((formats, index) => <div key={index}>
        {index > 0 && <DropdownMenuSeparator />}
        <DropdownMenuLabel className="text-xs text-muted-foreground">{t(index ? "records.documents" : "records.subtitles")} · {t(DISPLAY_LABELS[display])}</DropdownMenuLabel>
        {formats.map(format => <DropdownMenuItem key={format} data-testid={prefix + "-export-" + format} onSelect={() => void save(format)}>
          {index ? <FileText /> : <Captions />}{({ txt: "TXT", md: "Markdown", docx: "Word (.docx)", pdf: "PDF", srt: "SRT", vtt: "VTT" } as const)[format]}
        </DropdownMenuItem>)}
      </div>)}
      {studio && <><DropdownMenuSeparator /><DropdownMenuItem data-testid="realtime-export-studio" onSelect={studio}><Captions />{t("cues.open_studio")}</DropdownMenuItem></>}
    </DropdownMenuContent>
  </DropdownMenu>;
}

export function HistoryActions({ controller, status, settled }: Props & { settled: boolean }) {
  const { t } = useTranslation("realtime");
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!status?.session || saving) return;
    setSaving(true);
    try { await controller.call("saveRecord", { sessionId: status.session.id }); showToast(t("records.saved"), "success"); }
    catch (error) { showToast(t(ERROR_LABELS[realtimeErrorCodeOf(error)]), "error"); }
    finally { setSaving(false); }
  };
  return <>
    <MorphTooltip content={t("records.title")}><Button type="button" variant="ghost" size="icon-sm" aria-label={t("records.title")} data-testid="realtime-history" onClick={() => setOpen(true)}><History /></Button></MorphTooltip>
    {settled && <MorphTooltip content={t(status?.canSaveKey ? "records.save" : "records.no_storage")}><Button type="button" size="icon-sm" variant="ghost"
      data-testid="realtime-save-record" aria-label={t("records.save")} disabled={saving || !status?.canSaveKey} onClick={() => void save()}><Save /></Button></MorphTooltip>}
    {open && <HistoryDialog controller={controller} status={status} close={() => setOpen(false)} />}
  </>;
}

function HistoryDialog({ controller, status, close }: Props & { close: () => void }) {
  const { t } = useTranslation("realtime");
  const [records, setRecords] = useState<RecordInfo[]>([]);
  const [record, setRecord] = useState<Transcript | null>(null);
  const { filter: bySpeaker, picked, matches, choose } = useSpeakerFilter(record?.lines ?? []);
  const [remove, setRemove] = useState<RecordInfo | null>(null);
  const [problem, setProblem] = useState(false);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("");
  const [search, setSearch] = useState("");
  const [size, setSize] = useState(100);
  const [display, setDisplay] = useState<DisplayMode>("bilingual");
  useEffect(() => {
    let cancelled = false;
    controller.call("listRecords", {}).then(({ entries, unreadable }) => {
      if (!cancelled) { setRecords(entries); setProblem(unreadable > 0); }
    }, () => { if (!cancelled) setProblem(true); }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [controller]);
  const read = async (id: string) => {
    if (loading) return;
    setLoading(true);
    try {
      const value = transcriptSchema.parse(await controller.call("readRecord", { id }));
      setRecord(value);
      setSearch(""); choose("all"); setSize(100);
      setDisplay(value.lines.some(line => line.target) ? "bilingual" : "source");
    } catch { showToast(t("records.unreadable"), "error"); }
    finally { setLoading(false); }
  };
  const erase = async (info: RecordInfo) => {
    if (loading) return;
    setLoading(true);
    try { await controller.call("deleteRecord", { id: info.id }); setRecords(prev => prev.filter(row => row.id !== info.id)); }
    catch (error) { showToast(t(ERROR_LABELS[realtimeErrorCodeOf(error)]), "error"); }
    finally { setLoading(false); }
  };
  const date = (info: RecordInfo) => new Date(info.startedAt).toLocaleString();
  const route = (info: RecordInfo) => t(LANGUAGE_LABELS[info.language]) + " · " + t("cues.count", { count: info.count });
  const found = records.filter(info => [date(info), route(info), info.language, info.target].join(" ").toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  const term = search.trim().toLocaleLowerCase();
  const visible = (record?.lines ?? []).filter(line => matches(line) && (!term || [speakerLabel(line), line.source, line.target].join(" ").toLocaleLowerCase().includes(term)));
  const copyAll = picked || term ? t("records.matches") : t("cues.copy_all");
  const copy = () => {
    const text = visible.flatMap(line => {
      const content = display === "target" ? line.target : display === "source" ? line.source : [line.source, line.target].filter(Boolean).join("\n");
      return content ? [timeLabel(line.beginMs) + "  " + withSpeaker(line, content)] : [];
    }).join("\n\n");
    void navigator.clipboard.writeText(text).then(() => showToast(t("cues.copied"), "success"), () => showToast(t("cues.copy_failed"), "error"));
  };
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl" data-testid="realtime-records">
      <DialogHeader className="pr-6"><DialogTitle>{t("records.title")}</DialogTitle><DialogDescription>{record ? date(record.info) + " · " + route(record.info) : t("records.list_hint")}</DialogDescription></DialogHeader>
      <DialogTransition transitionKey={record?.info.id ?? "list"}>
        {record ? <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button variant="ghost" className="-ml-2" size="sm" onClick={() => setRecord(null)}><ArrowLeft />{t("records.back")}</Button>
            <div className="flex items-center gap-1">
              {visible.some(line => !line.interrupted) && <NotesButton controller={controller} select={() => ({ source: { recordId: record.info.id, updatedAt: record.info.updatedAt }, lines: visible })} />}
              <MorphTooltip content={copyAll}><Button size="icon-sm" variant="ghost" onClick={copy} disabled={!visible.length} aria-label={copyAll}><Copy /></Button></MorphTooltip>
              <ExportMenu controller={controller} display={display} record={record.info} filtered={!!term || picked} />
            </div>
          </div>
          <ToolRadioButtonGroup value={display} ariaLabel={t("settings.display")} onValueChange={setDisplay}
            options={DISPLAY_MODES.map(value => ({ value, label: t(DISPLAY_LABELS[value]), disabled: value !== "source" && !record.lines.some(line => line.target) }))} />
          <div className="flex items-center gap-2">
            <Input type="search" className="h-8 text-xs" placeholder={t("speakers.search")} aria-label={t("speakers.search")} value={search} onChange={e => { setSearch(e.target.value); setSize(100); }} />
            {bySpeaker}
          </div>
          {record.info.trimmed > 0 && <p className="text-xs text-muted-foreground">{t("cues.trimmed", { count: record.info.trimmed })}</p>}
          <div className="max-h-[42vh] overflow-auto overscroll-contain" data-testid="realtime-record-lines">
            {visible.slice(0, size).map(line => <div key={line.id} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-3 border-b py-2 text-[13px] leading-5 last:border-0">
              <div className="flex min-w-0 flex-col items-start"><time className="whitespace-nowrap text-[11px] tabular-nums text-muted-foreground">{line.estimated && "≈"}{timeLabel(line.beginMs)}</time><SpeakerTag unit={line} /></div>
              <div className="break-words">{display !== "target" && <p>{line.source}{line.interrupted && " …"}</p>}
                {display !== "source" && <p className="font-medium">{line.target || (display === "target" ? "—" : null)}</p>}</div>
            </div>)}
            {!visible.length && <p className="p-4 text-center text-xs text-muted-foreground">{t("speakers.no_match")}</p>}
            {visible.length > size && <Button variant="ghost" size="sm" className="w-full" onClick={() => setSize(n => n + 100)}>{t("records.more")}</Button>}
          </div>
        </div> : <div className="space-y-3">
          {problem && <p role="alert" className="text-xs text-destructive">{t("records.unreadable")}</p>}
          {!!records.length && <Input type="search" value={filter} onChange={e => setFilter(e.target.value)} placeholder={t("records.search")} aria-label={t("records.search")} />}
          <div className="max-h-[55vh] space-y-1 overflow-auto overscroll-contain">
            {!found.length && <p className="p-6 text-center text-sm text-muted-foreground">{t(loading ? "records.loading" : records.length ? "speakers.no_match" : "records.empty")}</p>}
            {found.map(info => {
              const inUse = status?.phase !== "idle" && status?.activeRecord === info.id && status?.session?.autoSave;
              return <div className="flex items-center gap-1 rounded-smooth-lg pr-1 hover:bg-accent/60" key={info.id}>
                <button className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-smooth-lg px-2 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  data-testid="realtime-read-record" disabled={loading} onClick={() => void read(info.id)}>
                  <span><span className="block font-medium tabular-nums">{date(info)}</span><span className="text-xs text-muted-foreground">{route(info)}</span></span><ChevronRight className="size-4 text-muted-foreground" />
                </button>
                <MorphTooltip content={t(inUse ? "records.delete_later" : "records.remove")}><Button variant="ghost" size="icon-sm" disabled={loading || inUse} data-testid="realtime-delete-record" aria-label={t("records.remove")} onClick={() => setRemove(info)}><Trash2 /></Button></MorphTooltip>
              </div>;
            })}
          </div>
        </div>}
      </DialogTransition>
      <ConfirmDialog open={!!remove} onOpenChange={open => { if (!open) setRemove(null); }} title={t("records.remove")} description={t("records.remove_body")} onConfirm={() => { if (remove) void erase(remove); }} />
    </DialogContent>
  </Dialog>;
}
