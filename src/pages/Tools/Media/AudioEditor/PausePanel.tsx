import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FoldHorizontal, Headphones, Search, X } from "lucide-react";
import { protectSelection } from "@/media-editing/review";
import { LOUDEST, QUIETEST } from "@/audio-editor/pauses";
import { formatTime, length, MAX_PARTS, takeOut, type Edit } from "@/audio-editor/timeline";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToolPanel } from "../../_shared/ui/ToolPanel";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";
import { JobBar, MediaSlider } from "../_shared/controls";
import type { Pause, Pauses } from "./usePauses";

const PAGE = 40;
const MIN = [0.5, 0.8, 1, 1.5, 2, 3, 5];
const KEEP = [0.1, 0.2, 0.3, 0.5, 1];
const short = (frames: number) => formatTime(frames).slice(0, -2);

/** Finds long pauses, shows them on the timeline, and shortens the ones that stay checked. */
export function PausePanel({ pauses, playing, edit, commit, hear, stop, silent, recording, disabled }: {
  playing: boolean; pauses: Pauses; edit: Edit; commit: (edit: Edit) => void; hear: (pause: Pause, ended?: () => void) => void; stop?: () => void; silent: boolean; recording: boolean; disabled: boolean;
}) {
  const { t } = useTranslation("recorder");
  const [page, setPage] = useState(0);
  const { open, ready, failed, pauses: rows, chosen, saved, min, keep, threshold, auto } = pauses;
  const [audition, setAudition] = useState<number | null>(null);
  const sequence = useRef(0);
  const protectedEdit = length(edit.selection) ? protectSelection(edit) : null;
  const stopReview = () => { sequence.current++; setAudition(null); stop?.(); };
  const review = (offset = 0) => {
    const ticket = ++sequence.current;
    const visit = (i: number) => {
      if (ticket !== sequence.current) return;
      if (!chosen[i]) { setAudition(null); return; }
      setPage(Math.floor(rows.indexOf(chosen[i]) / PAGE));
      setAudition(chosen[i].id);
      hear(chosen[i], () => visit(i + 1));
    };
    visit(offset);
  };
  useEffect(() => { if (recording || disabled || !open || !playing) { sequence.current++; setAudition(null); } }, [recording, disabled, open, playing]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  useEffect(() => { if (page >= pages) setPage(pages - 1); }, [page, pages]);
  const tooMany = edit.parts.length + chosen.length > MAX_PARTS;
  const apply = () => {
    const next = takeOut(edit, chosen.map(pause => pause.remove));
    if (next) { stopReview(); commit(next); }
  };

  return <ToolPanel icon={FoldHorizontal} title={t("pauses.title")}
    badge={ready && rows.length > 0 && <span className="text-[11px] tabular-nums text-muted-foreground" data-testid="pause-summary">{t("pauses.found", { count: rows.length })}</span>}
    actions={open ? <>
      <Button size="sm" data-testid="pause-apply" disabled={disabled || !chosen.length || tooMany} onClick={apply}>
        <FoldHorizontal />{t("pauses.apply", { count: chosen.length })}{saved > 0 && <span className="tabular-nums opacity-80">−{short(saved)}</span>}
      </Button>
      <StudioIconButton label={t("pauses.close")} data-testid="pause-close" onClick={() => { stopReview(); pauses.close(); }}><X /></StudioIconButton>
    </> : <Button size="sm" variant="outline" data-testid="pause-find" disabled={disabled || recording} onClick={pauses.start}><Search />{t("pauses.find")}</Button>}>
    <DialogTransition transitionKey={!open ? "closed" : failed ? "failed" : ready ? "ready" : "loading"}>
      {!open ? <p className="p-3 text-xs text-muted-foreground">{t("pauses.hint")}</p>
        : failed ? <div className="flex items-center gap-2 p-3 text-xs text-destructive" role="alert">{t("pauses.failed")}<Button size="sm" variant="outline" onClick={pauses.retry}>{t("pauses.retry")}</Button></div>
        : !ready ? <div className="space-y-2 p-3 text-xs text-muted-foreground">
          <p role="status">{recording ? t("editor.recording") : <>{t("pauses.reading")} <span className="tabular-nums">{pauses.loaded}/{pauses.count}</span></>}</p>
          <JobBar value={pauses.loaded / Math.max(1, pauses.count) * 100} label={t("pauses.reading")} />
        </div> : <>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-3 py-2.5 text-xs">
            <label className="flex items-center gap-2 text-muted-foreground">{t("pauses.min")}
              <Select value={String(min)} onValueChange={value => { stopReview(); pauses.setMin(+value); setPage(0); }}>
                <SelectTrigger size="sm" data-testid="pause-min" className="text-foreground"><SelectValue /></SelectTrigger>
                <SelectContent>{MIN.map(value => <SelectItem key={value} value={String(value)}>{t("settings.seconds", { value })}</SelectItem>)}</SelectContent>
              </Select>
            </label>
            <label className="flex items-center gap-2 text-muted-foreground">{t("pauses.keep")}
              <Select value={String(keep)} onValueChange={value => { stopReview(); pauses.setKeep(+value); }}>
                <SelectTrigger size="sm" data-testid="pause-keep" className="text-foreground"><SelectValue /></SelectTrigger>
                <SelectContent>{KEEP.filter(value => value < min).map(value => <SelectItem key={value} value={String(value)}>{t("settings.seconds", { value })}</SelectItem>)}</SelectContent>
              </Select>
            </label>
            <div className="flex items-center gap-2 text-muted-foreground">
              <span title={t("pauses.threshold_hint")}>{t("pauses.threshold")}</span>
              <MediaSlider data-testid="pause-threshold" aria-label={t("pauses.threshold")} title={t("pauses.threshold_hint")} className="w-32" min={QUIETEST} max={LOUDEST} value={threshold}
                onChange={e => { stopReview(); pauses.setThreshold(+e.target.value); setPage(0); }} />
              <span className="w-12 tabular-nums text-foreground">{threshold} dB</span>
              <Button size="sm" variant="ghost" disabled={auto} onClick={() => { stopReview(); pauses.setThreshold(null); }}>{t("pauses.auto")}</Button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 border-t px-3 py-2 text-xs">
            <Select value={pauses.gentle ? "gentle" : "normal"} disabled={disabled} onValueChange={v => { stopReview(); pauses.setGentle(v === "gentle"); }}>
              <SelectTrigger size="sm" data-testid="pause-strategy" aria-label={t("fine.strategy")}><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="normal">{t("fine.dialogue")}</SelectItem><SelectItem value="gentle">{t("fine.soft")}</SelectItem></SelectContent>
            </Select>
            {pauses.gentle && <>
              <Button variant="outline" size="sm" data-testid="pause-protect" disabled={!protectedEdit || disabled}
                onClick={() => { if (protectedEdit) { stopReview(); pauses.setGentle(true); commit(protectedEdit); } }}>{t("fine.protect")}</Button>
              {!!edit.protectedRanges?.length && <Button size="sm" variant="ghost" onClick={() => commit({ ...edit, protectedRanges: [] })}>{t("fine.clear")}</Button>}
              <span className="text-muted-foreground">{t(pauses.hasText ? "fine.guarded" : "fine.noCaptions")}</span>
            </>}
            {stop && !!chosen.length && <Button variant="outline" size="sm" disabled={silent || recording || disabled} data-testid="pause-listen-through"
              onClick={() => audition === null ? review() : stopReview()}>{t(audition === null ? "fine.listen" : "fine.stop")}</Button>}
            {audition !== null && <Button size="sm" variant="ghost" data-testid="pause-skip" onClick={() => {
              const i = chosen.findIndex(p => p.id === audition);
              if (i < 0) return stopReview();
              pauses.toggle(chosen[i]); stopReview(); review(i + 1);
            }}>{t("fine.skip")}</Button>}
          </div>
          {!rows.length ? <p role="status" data-testid="pause-none" className="border-t p-4 text-center text-xs text-muted-foreground">{t("pauses.none", { value: min })}</p> : <>
            <div className="max-h-64 space-y-0.5 overflow-auto border-t p-1.5">
              {rows.slice(page * PAGE, (page + 1) * PAGE).map(pause => <div key={pause.id} data-testid="pause-row" aria-current={audition === pause.id || undefined} className="flex min-h-8 flex-wrap items-center gap-3 rounded-md px-2 text-xs transition-colors hover:bg-muted/60 aria-[current=true]:bg-muted">
                <Checkbox checked={pause.on} disabled={disabled} aria-label={formatTime(pause.span.start)} onCheckedChange={() => { stopReview(); pauses.toggle(pause); }} />
                <button type="button" data-testid="pause-hear" disabled={silent || recording} title={t("pauses.hear")} onClick={() => { stopReview(); hear(pause); }}
                  className="group flex h-full min-w-0 flex-1 items-center gap-3 rounded-sm text-left tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <span className="font-mono text-[11px] text-muted-foreground">{short(pause.span.start)} – {short(pause.span.end)}</span>
                  <span className={"transition-colors " + (pause.on ? "" : "text-muted-foreground")}>{t("settings.seconds", { value: (length(pause.span) / 48000).toFixed(1) })}
                    {pause.on && length(pause.remove) > 0 && <span className="text-muted-foreground"> → {t("settings.seconds", { value: ((length(pause.span) - length(pause.remove)) / 48000).toFixed(1) })}</span>}</span>
                  {pauses.gentle && pause.protected && <span className="text-amber-700 dark:text-amber-400">{t("fine.protected")}</span>}
                  <Headphones aria-hidden className="ml-auto size-3.5 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
                </button>
              </div>)}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 border-t px-2.5 py-1.5 text-xs text-muted-foreground">
              <Button size="sm" variant="ghost" disabled={chosen.length === rows.length} onClick={() => { stopReview(); pauses.all(true); }}>{t("pauses.all")}</Button>
              <Button size="sm" variant="ghost" data-testid="pause-uncheck" disabled={!chosen.length} onClick={() => { stopReview(); pauses.all(false); }}>{t("trim.uncheck")}</Button>
              {tooMany && <span role="alert" className="ml-1 text-amber-700 dark:text-amber-400">{t("pauses.too_many")}</span>}
              {rows.length > PAGE && <span className="ml-auto flex items-center gap-1 tabular-nums">
                <Button variant="ghost" size="icon-sm" aria-label={t("trim.prev_page")} disabled={!page} onClick={() => setPage(page - 1)}>‹</Button>
                {page + 1} / {pages}
                <Button variant="ghost" size="icon-sm" aria-label={t("trim.next_page")} disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>›</Button>
              </span>}
            </div>
          </>}
        </>}
    </DialogTransition>
  </ToolPanel>;
}
