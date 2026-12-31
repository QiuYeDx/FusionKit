import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Download, Sparkles } from "lucide-react";
import { MorphTooltip } from "@/components/qiuye-ui/morph-tooltip";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { NotesRequest } from "@/realtime-subtitles/contract";
import { NOTE_KINDS, notesDocument, notesFingerprint, planNotes, type NotesResult } from "@/realtime-subtitles/notes";
import { DOCUMENT_FORMATS, textDocument, timeLabel, type TranscriptLine } from "@/realtime-subtitles/transcript";
import { realtimeErrorCodeOf, type RealtimeController } from "@/services/realtime-subtitles/controller";
import { useRealtimeSubtitlesPreferences } from "@/store/tools/realtime-subtitles/useRealtimeSubtitlesPreferences";
import { showToast } from "@/utils/toast";
import { ToolField } from "../../_shared/ui/ToolField";
import { SpeakerTag } from "./Speakers";
import { useTaskModel } from "./useSession";

type Selection = { source: NotesRequest["source"]; lines: TranscriptLine[] };

export function NotesButton({ controller, select }: { controller: RealtimeController; select: () => Selection }) {
  const { t } = useTranslation("realtime");
  const [snapshot, setSnapshot] = useState<Selection | null>(null);
  return <>
    <MorphTooltip content={t("notes.title")}><Button size="icon-sm" variant="ghost" data-testid="realtime-notes" aria-label={t("notes.title")} onClick={() => {
      const { source, lines } = select();
      setSnapshot({ source, lines: lines.filter(line => !line.interrupted) });
    }}><Sparkles /></Button></MorphTooltip>
    {snapshot && <NotesDialog controller={controller} snapshot={snapshot} close={() => setSnapshot(null)} />}
  </>;
}

function NotesDialog({ controller, snapshot, close }: { controller: RealtimeController; snapshot: Selection; close: () => void }) {
  const { t, i18n } = useTranslation("realtime");
  const model = useTaskModel();
  const destination = useMemo(() => {
    if (!model) return "";
    // Never echo a URL path, query, or embedded credentials back into the confirmation.
    try { return new URL(model.endpoint).host; } catch { return ""; }
  }, [model?.endpoint]);
  const tokenLimit = useRealtimeSubtitlesPreferences(state => state.tokens);
  const [from, setFrom] = useState("1"), [to, setTo] = useState(String(snapshot.lines.length));
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [result, setResult] = useState<NotesResult>();
  const job = useRef<string | null>(null);
  const [expanded, setExpanded] = useState<string[]>([]);
  const labels = { point: t("notes.point"), decision: t("notes.decision"), action: t("notes.action"), owner: t("notes.owner"), due: t("notes.due") };
  const first = Number(from), last = Number(to);
  const selection = useMemo(() => Number.isInteger(first) && Number.isInteger(last) && first > 0 && first <= last && last <= snapshot.lines.length
    ? snapshot.lines.slice(first - 1, last) : [], [first, last, snapshot]);
  const plan = useMemo(() => planNotes(selection), [selection]);
  const tooLarge = !plan || plan.input + plan.output > tokenLimit;
  const problem = !model ? t("notes.need_model") : !selection.length ? t("notes.invalid") : tooLarge ? t("notes.too_long") : null;
  const language = i18n.resolvedLanguage ?? i18n.language;
  useEffect(() => () => {
    if (job.current) void controller.call("closeNotes", { id: job.current }).catch(() => {});
    job.current = null;
  }, [controller]);

  const generate = async () => {
    if (!model || !plan || problem || busy || job.current) return;
    const id = crypto.randomUUID();
    job.current = id;
    setBusy(true); setError("");
    try {
      const fingerprint = await notesFingerprint(plan.batches);
      if (job.current !== id) return;
      const value = await controller.call("makeNotes", {
        id, fingerprint, source: snapshot.source, ids: selection.map(line => line.id), model, confirmed: true, tokenLimit,
        language: language === "en" || language === "ja" || language === "zh-Hant" ? language : "zh",
      });
      if (job.current === id) setResult(value);
    } catch (reason) {
      if (job.current === id) {
        job.current = null;
        setError(t(realtimeErrorCodeOf(reason) === "record_changed" ? "errors.record_changed" : "notes.failed"));
      }
    } finally { setBusy(false); }
  };
  const copy = () => {
    if (!result) return;
    const text = textDocument(notesDocument(t("notes.draft"), result.items, selection, labels), false);
    void navigator.clipboard.writeText(text).then(() => showToast(t("cues.copied"), "success"), () => showToast(t("cues.copy_failed"), "error"));
  };
  const save = async (format: typeof DOCUMENT_FORMATS[number]) => {
    if (!job.current) return;
    try {
      const saved = await controller.call("exportNotes", { id: job.current, format, labels, name: t("notes.draft") });
      if (saved) showToast(t("cues.exported", { name: saved.fileName }), "success");
    } catch { showToast(t("errors.save_failed"), "error"); }
  };
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent data-testid="realtime-notes-dialog" className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
      <DialogHeader className="pr-6"><DialogTitle>{t(result ? "notes.draft" : "notes.title")}</DialogTitle>
        <DialogDescription>{t(result ? "notes.verify" : "notes.hint")}</DialogDescription>
      </DialogHeader>
      <DialogTransition transitionKey={result ? "result" : "scope"}>
        {result ? <div className="space-y-3" data-testid="realtime-notes-result">
          {!result.items.length && <p className="py-4 text-center text-sm text-muted-foreground">{t("notes.none")}</p>}
          {NOTE_KINDS.map(kind => {
            const items = result.items.filter(item => item.kind === kind);
            if (!items.length) return null;
            return <section key={kind}>
              <h3 className="text-xs font-semibold text-muted-foreground">{labels[kind]}</h3>
              <Accordion type="multiple" value={expanded} onValueChange={setExpanded}>
                {items.map((item, i) => {
                  const key = kind + i;
                  return <AccordionItem key={key} value={key}>
                    <AccordionTrigger className="gap-1.5 py-2 text-[13px]">
                      <span className="min-w-0 break-words">
                        {item.text}
                        {item.owner && <span className="block text-xs text-muted-foreground">{labels.owner}　{item.owner}</span>}
                        {item.due && <span className="block text-xs text-muted-foreground">{labels.due}　{item.due}</span>}
                      </span>
                      <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground" title={t("notes.reference")}>{timeLabel(selection[item.refs[0] - 1].beginMs)}</span>
                    </AccordionTrigger>
                    <AccordionContent motionOpen={expanded.includes(key)} className="space-y-1 pb-2">
                      {item.refs.map(n => {
                        const line = selection[n - 1];
                        return <div key={n} className="rounded-smooth-lg bg-muted/60 p-2 text-xs leading-5">
                          <div className="flex items-center gap-2 text-muted-foreground"><time>{timeLabel(line.beginMs)}</time><SpeakerTag unit={line} /></div>
                          <p className="break-words">{line.source}</p>
                        </div>;
                      })}
                    </AccordionContent>
                  </AccordionItem>;
                })}
              </Accordion>
            </section>;
          })}
          {result.usage && <p className="text-xs text-muted-foreground">{t("notes.usage", result.usage)}</p>}
        </div> : <div className="space-y-3">
          {model && <p className="break-words text-sm font-medium">{[...new Set([model.name, model.modelKey, destination].filter(Boolean))].join(" · ")}</p>}
          <div className="grid grid-cols-2 gap-3">
            {([["from", from, setFrom], ["to", to, setTo]] as const).map(([key, value, change]) =>
              <ToolField key={key} htmlFor={"notes-" + key} label={t(key === "from" ? "notes.from" : "notes.to")}>
                <Input id={"notes-" + key} type="number" min={1} max={snapshot.lines.length} disabled={busy} value={value} onChange={e => change(e.target.value)} />
              </ToolField>)}
          </div>
          {selection.length > 0 && <div className="space-y-1.5 rounded-smooth-lg bg-muted/50 px-3 py-2 text-xs">
            <p className="tabular-nums text-muted-foreground">{timeLabel(selection[0].beginMs)} – {timeLabel(selection.at(-1)!.endMs ?? selection.at(-1)!.beginMs)}</p>
            <p className="truncate">{selection[0].source}</p>
            {selection.length > 1 && <p className="truncate">{selection.length > 2 && "… "}{selection.at(-1)!.source}</p>}
          </div>}
          {problem ? <p className="text-sm text-muted-foreground">{problem}</p> :
            <p className="text-xs text-muted-foreground">{t("notes.scope", { count: selection.length, batches: plan!.batches.length, tokens: plan!.input + plan!.output })}</p>}
          {busy && <p role="status" className="text-xs">{t("notes.generating")}</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>}
      </DialogTransition>
      <DialogFooter>
        {!result ? <>
          <Button variant="outline" onClick={close}>{t("common:action.cancel")}</Button>
          <Button disabled={busy || !!problem} onClick={() => void generate()} data-testid="realtime-notes-send"><Sparkles />{t("notes.send")}</Button>
        </> : result.items.length > 0 && <>
          <Button variant="outline" onClick={copy}><Copy />{t("cues.copy_all")}</Button>
          <DropdownMenu><DropdownMenuTrigger asChild><Button data-testid="realtime-notes-export"><Download />{t("cues.export")}</Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">{DOCUMENT_FORMATS.map(format => <DropdownMenuItem key={format} onSelect={() => void save(format)}>{format.toUpperCase()}</DropdownMenuItem>)}</DropdownMenuContent>
          </DropdownMenu>
        </>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
