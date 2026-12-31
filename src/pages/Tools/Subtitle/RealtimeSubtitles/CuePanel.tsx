import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDown, Copy, Languages, ListVideo, RotateCw, Trash2 } from "lucide-react";
import { useNavigate } from "react-router-dom";
import ConfirmDialog from "@/components/ConfirmDialog";
import { MorphTooltip } from "@/components/qiuye-ui/morph-tooltip";
import { speakerLabel, withSpeaker } from "@/realtime-subtitles/speakers";
import { cn } from "@/lib/utils";
import { toLines } from "@/realtime-subtitles/transcript";
import { NotesButton } from "./NotesDialog";
import { Input } from "@/components/ui/input";
import { SpeakerButton, SpeakerDialog, useSpeakerFilter } from "./Speakers";
import { Button } from "@/components/ui/button";
import { ExportMenu, HistoryActions } from "./TranscriptFiles";
import type { DisplayMode, RealtimeStatus } from "@/realtime-subtitles/contract";
import type { CueUnit } from "@/realtime-subtitles/cues";
import { useRealtimeUnits, type RealtimeController } from "@/services/realtime-subtitles/controller";
import { useRealtimeSubtitlesPreferences } from "@/store/tools/realtime-subtitles/useRealtimeSubtitlesPreferences";
import { showToast } from "@/utils/toast";
import { formatClock } from "../../Media/AudioRecorder/clock";
import { ToolPanel } from "../../_shared/ui/ToolPanel";
import { DISPLAY_LABELS, ERROR_LABELS } from "./labels";
import { useSession } from "./useSession";

/** Rows on the page; earlier ones come on request, so that hours of talk stay light. */
const PAGE = 200;

/** What a unit says in a way of showing it. */
export function unitText(unit: CueUnit, display: DisplayMode): string {
  const translated = unit.translation?.state === "done" ? unit.translation.text : "";
  return withSpeaker(unit, display === "source" || !translated ? unit.source : display === "target" ? translated : `${unit.source}\n${translated}`);
}

export function CuePanel({ status, controller }: { status: RealtimeStatus | null; controller: RealtimeController }) {
  const { t } = useTranslation("realtime");
  const units = useRealtimeUnits(controller);
  const preferred = useRealtimeSubtitlesPreferences(state => state.display);
  const display = status && status.phase !== "idle" ? status.display : preferred;
  const { failed } = useSession(controller, status);
  const [editing, setEditing] = useState<CueUnit | null>(null);
  const [query, setQuery] = useState("");
  const { people, filter, matches: selected, picked, choose } = useSpeakerFilter(units);
  const [shown, setShown] = useState(PAGE);
  const [following, setFollowing] = useState(true);
  const [clearing, setClearing] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!units.length) { setShown(PAGE); setFollowing(true); } }, [units.length]);
  useEffect(() => { setEditing(null); setQuery(""); choose("all"); setShown(PAGE); setFollowing(true); }, [status?.session?.id, choose]);
  const toEnd = useCallback(() => { const element = list.current; if (element) element.scrollTop = element.scrollHeight; }, []);
  // The newest line stays in view until the user looks at an earlier one.
  useEffect(() => { if (following && !query) toEnd(); }, [units, following, display, query, toEnd]);
  const onScroll = () => { const element = list.current; if (element) setFollowing(element.scrollHeight - element.scrollTop - element.clientHeight < 32); };
  const copy = useCallback((text: string) => { navigator.clipboard.writeText(text).then(() => showToast(t("cues.copied"), "success"), () => showToast(t("cues.copy_failed"), "error")); }, [t]);
  const retry = useCallback((unit: string | null) => { controller.call("translate", { unit }).catch(failed); }, [controller, failed]);
  const navigate = useNavigate();
  const toStudio = async () => {
    try {
      const { path, missing } = await controller.call("prepareStudio", { content: display, name: t("title") });
      const result = await window.subtitleStudio.importSubtitlePaths({ encoding: "utf-8", paths: [path] });
      const item = result.ok ? result.value.items[0] : undefined;
      if (!item?.ok) { showToast(t("errors.studio_unavailable"), "error"); return; }
      if (missing) showToast(t("cues.export_missing", { count: missing }), "warning");
      navigate(`/tools/subtitle/studio?view=documents&document=${encodeURIComponent(item.document.id)}`);
    } catch (error) { failed(error); }
  };
  const settled = units.some(unit => unit.status !== "partial");
  const term = query.trim().toLocaleLowerCase();
  const filtered = !!term || picked;
  const matches = filtered ? units.filter(unit => selected(unit) && (!term || [speakerLabel(unit), unit.source, unit.translation?.text].some(s => s?.toLocaleLowerCase().includes(term)))) : units;
  const copyAll = filtered ? t("records.matches") : t("cues.copy_all");
  const visible = matches.slice(-shown), missing = status?.untranslated ?? 0;

  return <ToolPanel icon={ListVideo} title={t("cues.title")} badge={units.length ? <span data-testid="realtime-count" className="text-[11px] tabular-nums text-muted-foreground">{t("cues.count", { count: units.length })}</span> : undefined} headerClassName="min-h-[49px] py-2"
    actions={<><HistoryActions controller={controller} status={status} settled={settled} />{units.length ? <>
      {display !== "source" && missing > 0 && !status?.translationError && status?.phase !== "stopping" && <Button type="button" size="sm" variant="outline" className="h-8" data-testid="realtime-translate-missing" onClick={() => retry(null)}><Languages className="size-3.5" />{t("cues.translate_missing", { count: missing })}</Button>}
      {status?.session && matches.some(u => u.status === "final") && <NotesButton controller={controller} select={() => ({ source: { sessionId: status.session!.id }, lines: toLines(matches) })} />}
      <MorphTooltip content={copyAll}><Button type="button" size="icon-sm" variant="ghost" data-testid="realtime-copy-all" disabled={!matches.length} aria-label={copyAll} onClick={() => copy(matches.map(unit => unitText(unit, display)).join(display === "bilingual" ? "\n\n" : "\n"))}><Copy /></Button></MorphTooltip>
      <ExportMenu controller={controller} display={display} filtered={filtered} disabled={!settled} studio={() => void toStudio()} />
      <MorphTooltip content={t("cues.clear")}><Button type="button" size="icon-sm" variant="ghost" data-testid="realtime-clear" aria-label={t("cues.clear")} onClick={() => setClearing(true)}><Trash2 /></Button></MorphTooltip>
    </> : null}</>}>
    {status?.recording === "failed" && <p role="alert" className="border-b p-3 text-xs text-destructive">{t("records.failed")}</p>}
    {units.length === 0 ? <p data-testid="realtime-empty" className="px-6 py-10 text-center text-xs leading-5 text-muted-foreground">{t("cues.empty")}</p>
      : <div className="relative">
        <div className="flex items-center gap-2 border-b px-3 py-2">
        <Input type="search" className="h-8 text-xs" data-testid="realtime-search" placeholder={t("speakers.search")} aria-label={t("speakers.search")}
          value={query} onChange={e => { setQuery(e.target.value); setShown(PAGE); }} />
        {filtered && <span className="text-xs tabular-nums text-muted-foreground">{matches.length}/{units.length}</span>}
        {filter}
      </div>
      {!!status?.trimmed && <p className="border-b px-3 py-1.5 text-[11px] text-muted-foreground">
        {t(status.session?.autoSave && status.recording !== "failed" && status.recording !== "off" ? "records.complete" : "records.recent", { count: status.trimmed })}
      </p>}
      <div ref={list} onScroll={onScroll} tabIndex={0} role="log" aria-live="off" aria-label={t("cues.title")} data-testid="realtime-cues" className="max-h-[420px] min-h-40 overflow-y-auto overscroll-contain px-1 py-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          {!visible.length && <p className="p-4 text-center text-xs text-muted-foreground">{t("speakers.no_match")}</p>}
          {matches.length > shown && <div className="flex justify-center py-1"><Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setFollowing(false); setShown(count => count + PAGE); }}>{t("cues.earlier", { count: matches.length - shown })}</Button></div>}
          {visible.map(unit => <Row key={unit.id} unit={unit} display={display} copy={copy} retry={retry} edit={setEditing} />)}
        </div>
        {!following && !term && <Button type="button" size="sm" variant="secondary" className="absolute bottom-3 left-1/2 h-7 -translate-x-1/2 text-xs shadow-sm" data-testid="realtime-latest" onClick={() => { setFollowing(true); toEnd(); }}><ArrowDown className="size-3" />{t("cues.latest")}</Button>}
      </div>}
    {editing && status?.session && <SpeakerDialog unit={editing} people={people} close={() => setEditing(null)} save={async edit => {
      try { await controller.call("editSpeaker", { sessionId: status.session!.id, edit }); setEditing(null); }
      catch (error) { failed(error); }
    }} />}
    <ConfirmDialog open={clearing} onOpenChange={setClearing} title={t("cues.clear_title")} description={t("records.clear")} confirmText={t("cues.clear")} onConfirm={() => { setClearing(false); controller.call("clear", {}).catch(failed); }} />
  </ToolPanel>;
}

const Row = memo(function Row({ unit, display, copy, retry, edit }: { edit: (unit: CueUnit) => void; unit: CueUnit; display: DisplayMode; copy: (text: string) => void; retry: (unit: string) => void }) {
  const { t } = useTranslation("realtime");
  const { translation, status } = unit;
  const done = translation?.state === "done", coming = translation?.state === "waiting" || translation?.state === "running";
  const draft = display !== "source" && !done && unit.draft;
  const source = display !== "target" || (!done && !draft);
  const labeled = !!(unit.speaker || unit.channel);
  const problem = display === "source" || !translation || done || coming ? null : translation.state === "failed" ? t("cues.failed", { reason: t(ERROR_LABELS[translation.error ?? "unknown"]) }) : t("cues.skipped");
  return <div data-testid="realtime-cue" data-status={status} data-translation={translation?.state} className="group grid grid-cols-[4.25rem_minmax(0,1fr)_auto] items-start gap-x-2 rounded-smooth-md px-2 py-1.5 text-[13px] leading-5 transition-colors hover:bg-muted/50">
    <div className="flex min-w-0 flex-col items-start">
      <time className="text-[11px] leading-5 tabular-nums text-muted-foreground" title={unit.estimated ? t("speakers.estimated") : undefined}>{unit.estimated && "≈"}{formatClock(unit.beginMs)}</time>
      {labeled && <SpeakerButton unit={unit} edit={edit} />}
    </div>
    <div className="min-w-0 select-text wrap-anywhere">
      {source && <p className={cn(status !== "final" && "text-muted-foreground", display === "target" && "text-muted-foreground")}>{unit.source}{status === "interrupted" && <span className="ml-1.5 text-[11px]">{t("cues.interrupted")}</span>}</p>}
      {display !== "source" && done && <p className={cn(display === "bilingual" && "font-medium")}>{translation.text}</p>}
      {draft && <p data-testid="realtime-draft" className="text-muted-foreground"><span className="mr-1.5 text-[11px]">{t("cues.draft")}</span>{draft.text}</p>}
      {display !== "source" && !draft && coming && <p className="animate-pulse text-xs leading-5 text-muted-foreground motion-reduce:animate-none">{t("cues.translating")}</p>}
      {problem && <p className="flex flex-wrap items-center gap-x-1.5 text-[11px] leading-5 text-amber-700 dark:text-amber-400">{problem}
        <button type="button" data-testid="realtime-retry" className="inline-flex items-center gap-0.5 rounded-sm font-medium underline-offset-3 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => retry(unit.id)}><RotateCw aria-hidden className="size-3" />{t("cues.retry")}</button></p>}
    </div>
    <div className="flex items-center gap-1">
      {!labeled && <SpeakerButton unit={unit} edit={edit} />}
      <Button type="button" size="icon-sm" variant="ghost" className="-my-0.5 size-6 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100" aria-label={t("cues.copy")} onClick={() => copy(unitText(unit, display))}><Copy className="size-3" /></Button>
    </div>
  </div>;
});
