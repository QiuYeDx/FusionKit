import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Captions as Icon, ChevronDown, Download, FilePlus2, Mic, Scissors, Search, X } from "lucide-react";
import { formatTime, MAX_PARTS, withParts, type Edit, type Span } from "@/audio-editor/timeline";
import { collectLines } from "@/media-editing/review";
import { savedLength } from "@/media-editing/pace";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cueSelection, mapCaptions, selectMatches, type Captions, type Cue, type Mapped } from "@/media-editing/timeline";
import type { Tempo } from "@/media-editing/pace";
import type { Choice, TextApi } from "@/media-editing/contract";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";
import { cn } from "@/lib/utils";
import { showToast } from "@/utils/toast";
import { ToolPanel } from "../../_shared/ui/ToolPanel";
import { useTranscribe } from "../_shared/useTranscribe";
import { settled } from "../_shared/settled";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";

const PAGE = 40;

/** One line. It does not redraw for the playhead, only when it becomes or stops being the current one. */
const CueRow = memo(function CueRow({ cue: { source, output, index, review }, current, checked, locked, side, onCheck, onPick }: {
  cue: Mapped; current: boolean; checked: boolean; locked: boolean; side: boolean; onCheck: (index: number, value: boolean) => void; onPick: (index: number) => void;
}) {
  const { t } = useTranslation("recorder");
  return <div data-testid="caption-row" data-current={current || undefined}
    className={cn("relative flex items-start gap-3 rounded-md px-2 transition-colors duration-200 hover:bg-muted/60 data-current:bg-[color-mix(in_oklab,var(--tool-media)_10%,transparent)]", !output && "opacity-55")}>
    <span className="flex h-8 items-center"><Checkbox checked={checked} aria-label={source.text} disabled={!output || locked} onCheckedChange={value => onCheck(index, value === true)} /></span>
    <button type="button" className="flex min-w-0 flex-1 items-start gap-3 rounded-sm py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
      disabled={!output || locked} onClick={() => onPick(index)}>
      <span className="shrink-0 font-mono text-[11px] leading-5 tabular-nums text-muted-foreground" title={t("trim.mapHint")}>
        {side ? (output ? formatTime(output.start) : "—") : <>{formatTime(source.start)} → {output ? formatTime(output.start) : "—"}</>}
      </span>
      <span className={cn("min-w-0 flex-1 whitespace-pre-wrap break-words text-xs leading-5", !output && "line-through decoration-foreground/40")}>{source.text}</span>
      {(!output || review) && <span className={cn("shrink-0 text-[11px] leading-5", review ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>{output ? t("trim.review") : t("trim.removed")}</span>}
    </button>
  </div>;
});

/** The lines of a caption file, to pick parts of the edit by what is said. Beside the picture (`side`) or as a panel of its own. */
export const CaptionPanel = settled(function CaptionPanel({ id, api, captions, setCaptions, edit, commit, change, frames, streams, disabled, stop, cue, playing, side = false, tempo, sourceHasAudio = true, track, saveDraft, hear, collect }: {
  hear?: (range: Span, done: () => void) => void;
  collect?: (ranges: Span[]) => void;
  /** For the times in the files that are saved. */
  tempo?: Tempo;
  id: string; api: TextApi; captions?: Captions; setCaptions: (value?: Captions) => void;
  edit: Edit; commit: (edit: Edit) => void; change: (edit: Edit) => void; frames?: Float64Array;
  track: number | null; saveDraft: () => Promise<void>;
  streams?: Choice[]; disabled: boolean; stop: () => void; sourceHasAudio?: boolean;
  /** The line at the playhead: it is marked, and followed while playing. */
  cue?: Cue; playing: boolean; side?: boolean;
}) {
  const { t } = useTranslation("recorder");
  const reduce = useReducedMotionPreference();
  const transcribe = useTranscribe();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [padding, setPadding] = useState({ before: 0, after: 0 });
  const [adjusting, setAdjusting] = useState(false);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState(new Set<number>());
  const audition = useRef(0);
  useEffect(() => {
    // Restoring a snapshot can replace the subtitle edition without going through the import button.
    setSelected(new Set()); setFilter("all"); setPage(0); setSearch("");
    return () => { audition.current++; };
  }, [captions]);
  const [working, setWorking] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const mapped = useMemo(() => mapCaptions(captions?.cues ?? [], edit.parts), [captions, edit.parts]);
  const counts = useMemo(() => {
    let review = 0, removed = 0;
    for (const cue of mapped) {
      if (cue.review) review++;
      if (!cue.output) removed++;
    }
    return { review, removed };
  }, [mapped]);
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    const list = filter === "selected" ? mapped.filter(c => c.output && selected.has(c.index))
      : filter === "review" ? mapped.filter(c => c.review) : mapped;
    return query ? list.filter(c => c.source.text.toLowerCase().includes(query)) : list;
  }, [mapped, search, selected, filter]);
  useEffect(() => { if (page > 0 && page * PAGE >= rows.length) setPage(Math.max(0, Math.ceil(rows.length / PAGE) - 1)); }, [page, rows.length]);
  const picked = useMemo(() => Array.from(selected, i => mapped[i]).filter(row => row?.output), [mapped, selected]);
  const keep = useMemo(() => collectLines(edit.parts, picked.map(row => row.source), padding.before, padding.after, frames), [edit.parts, picked, frames, padding]);
  const saved = useMemo(() => savedLength(keep, tempo ?? edit), [keep, tempo, edit]);
  function listen() {
    stop();
    const ticket = ++audition.current;
    const ranges = keep.slice(0, 3).map(item => cueSelection(edit.parts, item, frames));
    const play = (i: number) => { if (audition.current === ticket && ranges[i]) hear?.(ranges[i]!, () => play(i + 1)); };
    play(0);
  }
  const locked = working || disabled;
  const nothingToPick = locked || !rows.some(row => row.output);
  const current = useMemo(() => cue ? captions!.cues.indexOf(cue) : -1, [captions, cue]);
  useEffect(() => {
    if (!playing || current < 0 || search.trim()) return;
    const visibleIndex = filter === "all" ? current : rows.indexOf(mapped[current]);
    if (visibleIndex < 0) return;
    setPage(Math.floor(visibleIndex / PAGE));
    // The page may just have turned; its rows are there in the next frame.
    const next = requestAnimationFrame(() => {
      const box = list.current, row = box?.querySelector<HTMLElement>("[data-current]");
      // Only the list moves, never the page around it.
      if (box && row) box.scrollTo({ top: row.offsetTop - box.clientHeight / 2 + row.offsetHeight / 2, behavior: reduce ? "auto" : "smooth" });
    });
    return () => cancelAnimationFrame(next);
  }, [current, playing, search, reduce, filter, rows, mapped]);

  const picks = useRef<{ check: (index: number, value: boolean) => void; pick: (index: number) => void }>(null!);
  picks.current = {
    check: (index, value) => setSelected(previous => {
      const next = new Set(previous);
      if (value) next.add(index); else next.delete(index);
      return next;
    }),
    pick: index => {
      stop();
      const selection = cueSelection(edit.parts, mapped[index].source, frames);
      if (selection) change({ ...edit, selection, cursor: selection.start });
    },
  };
  const [handlers] = useState(() => ({
    check: (index: number, value: boolean) => picks.current.check(index, value),
    pick: (index: number) => picks.current.pick(index),
  }));

  async function load(stream?: number, clear = false) {
    stop();
    setWorking(true);
    try {
      const result = await api.captions({ id, stream, clear });
      if (result || clear) {
        setCaptions(result ?? undefined);
      }
    } catch { showToast(t("trim.badText"), "error"); }
    finally { setWorking(false); }
  }
  async function save() {
    setWorking(true);
    try {
      const names = await api.saveText({ id, parts: edit.parts, tempo: tempo && { speed: tempo.speed, paces: tempo.paces } });
      showToast(names.join(" · "), "success");
    } catch { showToast(t("editor.exportError"), "error"); }
    finally { setWorking(false); }
  }

  const open = <Button size="sm" variant="outline" data-testid="caption-open" disabled={locked} onClick={() => void load()}><FilePlus2 />{t("trim.loadText")}</Button>;
  async function sendToStudio() {
    if (locked || track === null) return;
    stop(); setWorking(true);
    try {
      await saveDraft();
      const target = await api.prepareTranscription({ id, track });
      await transcribe(target.path, target.invitation);
    } catch { showToast(t("export.sourceChanged"), "error"); }
    finally { setWorking(false); }
  }
  const send = sourceHasAudio && <StudioIconButton label={t(track === null ? "backToEdit.selectTrack" : "trim.transcribe")}
    data-testid="caption-transcribe" disabled={locked || track === null} onClick={() => void sendToStudio()}><Mic /></StudioIconButton>;
  const actions = captions ? side ? <>
    {send}
    <StudioIconButton label={t("trim.saveText")} data-testid="caption-save" disabled={locked} onClick={() => void save()}><Download /></StudioIconButton>
    <StudioIconButton label={t("trim.loadText")} data-testid="caption-open" disabled={locked} onClick={() => void load()}><FilePlus2 /></StudioIconButton>
    <StudioIconButton label={t("trim.removeText")} disabled={locked} onClick={() => void load(undefined, true)}><X /></StudioIconButton>
  </> : <>
    <Button size="sm" variant="outline" data-testid="caption-save" disabled={locked} onClick={() => void save()}><Download />{t("trim.saveText")}</Button>
    {open}{send}
    <StudioIconButton label={t("trim.removeText")} disabled={locked} onClick={() => void load(undefined, true)}><X /></StudioIconButton>
  </> : side ? null : open;
  const summary = captions && <span className="text-[11px] text-muted-foreground" data-testid="caption-summary" title={counts.review ? t("trim.reviewHint") : undefined}>{[t("trim.lines", { count: mapped.length }), counts.review && t("trim.review") + " " + counts.review, counts.removed && t("trim.removed") + " " + counts.removed].filter(Boolean).join(" · ")}</span>;

  const empty = <div
    // In a low window the panel is, too: "safe" keeps the beginning in reach when it has to scroll.
    className={cn("flex items-center gap-2 text-xs text-muted-foreground", side ? "h-full flex-col justify-center-safe gap-2.5 overflow-y-auto px-5 py-3 text-center" : "flex-wrap p-3")}>
    {side && <Icon aria-hidden className="size-6 text-muted-foreground/60" />}
    <span className={side ? "max-w-72 leading-5" : ""}>{t("trim.textHint")}</span>
    <div className={cn("flex min-w-0 max-w-full flex-wrap gap-2", side && "justify-center")}>
      {side && open}
      {streams?.map(s => <Button key={s.index} size="sm" variant="outline" data-testid="caption-embedded" className="min-w-0 max-w-full" disabled={locked} onClick={() => void load(s.index)}>
        <span className="truncate">{s.label}</span>
      </Button>)}
      {sourceHasAudio && <Button size="sm" variant="ghost" data-testid="caption-transcribe" disabled={locked || track === null} title={t("backToEdit.original")}
        onClick={() => void sendToStudio()}><Mic />{t(track === null ? "backToEdit.selectTrack" : "trim.transcribe")}</Button>}
    </div>
  </div>;
  const body = captions ? <>
    {captions.skipped && <p role="status" className="px-3 pt-2 text-xs text-amber-700 dark:text-amber-400">{t("trim.skippedLines", { amount: captions.skipped })}</p>}
    <div className="flex items-center gap-1.5 px-2.5 py-2">
      <div className="relative min-w-0 flex-1">
        <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input className="h-7 pl-8 text-xs md:text-xs" type="search" data-testid="caption-search" placeholder={t("trim.search")} aria-label={t("trim.search")}
          value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} />
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" data-testid="caption-filter" aria-label={t("cueCut.filter")}>
            {t(filter === "selected" ? "cueCut.selected" : filter === "review" ? "cueCut.review" : "cueCut.all")}<ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          {["all", "selected", "review"].map(key => <DropdownMenuItem key={key} onSelect={() => { setPage(0); setFilter(key); }}>
            {t(key === "selected" ? "cueCut.selected" : key === "review" ? "cueCut.review" : "cueCut.all")}
          </DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="flex shrink-0 items-center">
        <Button size="sm" variant="ghost" data-testid="caption-add" disabled={nothingToPick}
          onClick={() => setSelected(previous => selectMatches(previous, rows))}>{picked.length ? t("trim.addMatches") : t("trim.selectMatches")}</Button>
        {picked.length > 0 && <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon-sm" variant="ghost" data-testid="caption-match-options" aria-label={t("trim.matchOptions")} disabled={nothingToPick}><ChevronDown /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem data-testid="caption-replace" onSelect={() => setSelected(selectMatches(selected, rows, true))}>{t("trim.onlyMatches")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>}
      </div>
    </div>
    {adjusting && <div className="flex flex-wrap items-center gap-1 border-t px-2 py-1 text-xs">
      {(["before", "after"] as const).map(key => <label key={key} className="flex items-center gap-1">
        {t(key === "before" ? "cueCut.before" : "cueCut.after")}
        <Select disabled={locked} value={String(padding[key])} onValueChange={v => { stop(); setPadding(previous => ({ ...previous, [key]: +v })); }}>
          <SelectTrigger size="sm" data-testid={"caption-" + key} className="text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>{[0, 50, 100, 200, 300, 500, 800, 1000, 1500].map(n => <SelectItem value={String(n)} key={n}>{n} ms</SelectItem>)}</SelectContent>
        </Select>
      </label>)}
    </div>}
    <div ref={list} className={cn("relative space-y-0.5 overflow-auto border-t px-1.5 py-1.5", side ? "min-h-20 flex-1" : "max-h-64")}>
      {!rows.length && <p className="p-3 text-center text-xs text-muted-foreground">{t("trim.empty")}</p>}
      {rows.slice(page * PAGE, (page + 1) * PAGE).map(item => <CueRow key={item.index} cue={item} side={side} current={item.index === current} checked={selected.has(item.index)} locked={locked}
        onCheck={handlers.check} onPick={handlers.pick} />)}
    </div>
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 border-t px-2.5 py-1.5 text-xs text-muted-foreground">
      <Button size="sm" variant="outline" data-testid="caption-keep" disabled={locked || !keep.length || keep.length > MAX_PARTS}
        onClick={() => { commit(withParts(edit, keep)); setSelected(new Set()); setFilter("all"); }}>
        <Scissors />{t("trim.keepLines")} · <span className="tabular-nums">{keep.length}</span>
      </Button>
      {picked.length > 0 && <>
        <span data-testid="caption-picked" className="tabular-nums" role="status">{t("trim.picked", { amount: picked.length })} · {t("cueCut.result", { segments: keep.length, time: formatTime(saved) })}</span>
        <Button variant="ghost" size="sm" aria-expanded={adjusting} data-testid="caption-adjust" onClick={() => setAdjusting(!adjusting)}>
          {t("cueCut.padding")}{(padding.before > 0 || padding.after > 0) && " · " + padding.before + "/" + padding.after + " ms"}</Button>
        <Button variant="ghost" size="sm" disabled={locked || !hear || !keep.length} data-testid="caption-audition" onClick={listen}>
          {t("cueCut.listen", { amount: Math.min(keep.length, 3) })}</Button>
        {collect && <Button variant="ghost" size="sm" disabled={locked || !keep.length} data-testid="caption-collect" onClick={() => collect(keep)}>{t("cueCut.collect")}</Button>}
      </>}
      <Button size="sm" variant="ghost" disabled={locked || !selected.size} onClick={() => { setSelected(new Set()); setFilter("all"); }}>{t("trim.uncheck")}</Button>
      {!side && <span className="ml-2">{t("trim.mapHint")}</span>}
      {rows.length > PAGE && <span className="ml-auto flex items-center gap-1 tabular-nums">
        <Button variant="ghost" size="icon-sm" aria-label={t("trim.prev_page")} disabled={!page} onClick={() => setPage(page - 1)}>‹</Button>
        {page + 1} / {Math.ceil(rows.length / PAGE)}
        <Button variant="ghost" size="icon-sm" aria-label={t("trim.next_page")} disabled={(page + 1) * PAGE >= rows.length} onClick={() => setPage(page + 1)}>›</Button>
      </span>}
    </div>
  </> : empty;

  if (side) return <section aria-label={t("trim.byText")} className="flex min-h-72 min-w-0 flex-col overflow-y-auto overflow-x-hidden rounded-lg border md:absolute md:inset-0 md:min-h-0">
    {captions && <header className="flex items-center gap-2 border-b py-1.5 pl-3 pr-1.5">
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate text-xs font-medium" title={captions.name}>{captions.name}</span>
      <span className="ml-auto shrink-0">{summary}</span>
      <div className="flex shrink-0 items-center">{actions}</div>
    </header>}
    {body}
  </section>;
  return <ToolPanel icon={Icon} title={captions ? <span title={captions.name}>{t("trim.byText")} · {captions.name}</span> : t("trim.byText")} badge={summary} actions={actions} bodyClassName="text-xs">{body}</ToolPanel>;
});
