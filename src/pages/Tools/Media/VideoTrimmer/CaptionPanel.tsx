import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Captions as Icon, Download, FilePlus2, Scissors, X } from "lucide-react";
import { formatTime, MAX_PARTS, point, type Edit } from "@/audio-editor/timeline";
import { cueSelection, fromText, mapCaptions, type Captions } from "@/media-editing/timeline";
import type { Choice, TextApi } from "@/media-editing/contract";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { showToast } from "@/utils/toast";
import { ToolPanel } from "../../_shared/ui/ToolPanel";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";

const PAGE = 40;
export function CaptionPanel({ id, api, captions, setCaptions, edit, commit, change, frames, streams, disabled, stop }: {
  id: string; api: TextApi; captions?: Captions; setCaptions: (value?: Captions) => void;
  edit: Edit; commit: (edit: Edit) => void; change: (edit: Edit) => void; frames?: Float64Array;
  streams?: Choice[]; disabled: boolean; stop: () => void;
}) {
  const { t } = useTranslation("recorder");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState(new Set<number>());
  const [working, setWorking] = useState(false);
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
    return query ? mapped.filter(c => c.source.text.toLowerCase().includes(query)) : mapped;
  }, [mapped, search]);
  const keep = useMemo(() => fromText(edit.parts, Array.from(selected, i => mapped[i].source), frames), [edit.parts, mapped, selected, frames]);
  const locked = working || disabled;
  async function load(stream?: number, clear = false) {
    stop();
    setWorking(true);
    try {
      const result = await api.captions({ id, stream, clear });
      if (result || clear) {
        setCaptions(result ?? undefined);
        setSelected(new Set());
        setSearch("");
        setPage(0);
      }
    } catch { showToast(t("trim.badText"), "error"); }
    finally { setWorking(false); }
  }
  async function save() {
    setWorking(true);
    try {
      const names = await api.saveText({ id, parts: edit.parts });
      showToast(names.join(" · "), "success");
    } catch { showToast(t("editor.exportError"), "error"); }
    finally { setWorking(false); }
  }
  return <ToolPanel icon={Icon} title={t("trim.byText")}
    actions={<>
      {captions && <Button size="sm" variant="outline" data-testid="caption-save" disabled={locked} onClick={() => void save()}><Download />{t("trim.saveText")}</Button>}
      <Button size="sm" variant="outline" data-testid="caption-open" disabled={locked} onClick={() => void load()}><FilePlus2 />{t("trim.loadText")}</Button>
    </>} bodyClassName="text-xs">
    {!captions && <div className="flex flex-wrap items-center gap-2 p-3 text-muted-foreground">
      <span>{t("trim.textHint")}</span>
      {streams?.map(s => <Button key={s.index} size="sm" variant="outline" data-testid="caption-embedded" className="min-w-0 max-w-full" disabled={locked} onClick={() => void load(s.index)}>
        <span className="truncate">{s.label}</span>
      </Button>)}
    </div>}
    {captions && <>
      <div className="flex flex-wrap items-center gap-2 px-3 pt-2">
        <span className="max-w-56 truncate font-medium">{captions.name}</span>
        <StudioIconButton label={t("trim.removeText")} disabled={locked} onClick={() => void load(undefined, true)}><X /></StudioIconButton>
        <span className="text-muted-foreground" data-testid="caption-summary">
          {t("trim.review")} {counts.review} · {t("trim.removed")} {counts.removed}
        </span>
        {captions.skipped && <span role="status" className="text-amber-700 dark:text-amber-400">{t("trim.skippedLines", { amount: captions.skipped })}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-2 p-3">
        <Input className="h-8 min-w-36 flex-1 text-xs" type="search" data-testid="caption-search" placeholder={t("trim.search")} aria-label={t("trim.search")}
          value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} />
        <Button size="sm" variant="ghost" onClick={() => setSelected(new Set(rows.filter(r => r.output).map(m => m.index)))}>{t("trim.selectMatches")}</Button>
        <Button size="sm" variant="ghost" disabled={!selected.size} onClick={() => setSelected(new Set())}>{t("editor.clear")}</Button>
        <Button size="sm" variant="outline" data-testid="caption-keep" disabled={locked || !keep.length || keep.length > (frames ? 32 : MAX_PARTS)}
          onClick={() => { commit({ ...edit, parts: keep, cursor: 0, selection: point(0) }); setSelected(new Set()); }}>
          <Scissors />{t("trim.keepLines")} · {keep.length}
        </Button>
      </div>
      <div className="max-h-60 overflow-auto border-y">
        {!rows.length && <p className="p-3 text-muted-foreground">{t("trim.empty")}</p>}
        {rows.slice(page * PAGE, (page + 1) * PAGE).map(({ source, output, index, review }) =>
          <div key={index} data-testid="caption-row" className="flex items-center gap-3 border-b px-3 last:border-none hover:bg-muted/40">
            <input type="checkbox" className="accent-[var(--tool-media)]" checked={selected.has(index)} aria-label={source.text} disabled={!output || locked}
              onChange={e => {
                const next = new Set(selected);
                if (e.target.checked) next.add(index); else next.delete(index);
                setSelected(next);
              }} />
            <button className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 py-2 text-left disabled:opacity-50"
              disabled={!output || locked} onClick={() => {
                if (!output) return;
                stop();
                const selection = cueSelection(edit.parts, source, frames);
                if (!selection) return;
                change({ ...edit, selection, cursor: selection.start });
              }}>
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{formatTime(source.start)} → {output ? formatTime(output.start) : "—"}</span>
              <span className="whitespace-pre-wrap break-words">{source.text}</span>
              <span className={review ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"}>{!output ? t("trim.removed") : review ? t("trim.review") : ""}</span>
            </button>
          </div>)}
      </div>
      <div className="flex flex-wrap items-center gap-2 p-2 text-muted-foreground">
        <span className="mr-auto">{t("trim.mapHint")}</span>
        {rows.length > PAGE && <>
          <Button variant="ghost" size="sm" disabled={!page} onClick={() => setPage(page - 1)}>‹</Button>
          {page + 1} / {Math.ceil(rows.length / PAGE)}
          <Button variant="ghost" size="sm" disabled={(page + 1) * PAGE >= rows.length} onClick={() => setPage(page + 1)}>›</Button>
        </>}
      </div>
    </>}
  </ToolPanel>;
}
