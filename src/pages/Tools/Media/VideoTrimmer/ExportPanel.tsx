import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { motion } from "motion/react";
import { Download, FolderOpen, Play } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { clips, clipName, duration, formatTime, length, RATE, setName, slice, treated, type Edit, type Span } from "@/audio-editor/timeline";
import { favoriteClips, hasMappedCues, copyIssue, lowerBound, reviewCount, planCuts, type Captions, type Mode, type Scope } from "@/media-editing/timeline";
import { savedLength } from "@/media-editing/pace";
import { reviewCopies } from "@/media-editing/review";
import { cutBudget, scopeIssue } from "@/media-editing/export-plan";
import { ExportScopeNotice } from "../_shared/ExportScopeNotice";
import { ExportFailureNotice } from "../_shared/ExportFailureNotice";
import type { VideoDraft, VideoJob, VideoProject } from "@/media-editing/contract";
import { GIF_RATES, GIF_SECONDS, GIF_WIDTHS, gifSize, isPlain, outputSize, SIZES, type Gif, type Size } from "@/media-editing/look";
import { EXPORT_PANEL } from "../_shared/ExportJump";
import { useOutputName, ExportPreview } from "../_shared/ExportPreview";
import { PieceNames } from "../_shared/PieceNames";
import { showToast } from "@/utils/toast";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { Checkbox } from "@/components/ui/checkbox";
import { DoneMark, JobBar } from "../_shared/controls";
import { ToolPanel } from "../../_shared/ui/ToolPanel";
import { ToolRadioButtonGroup } from "../../_shared/ui/ToolRadioButtonGroup";
import { VIDEO_TRIMMER_ROUTE } from "@/constants/router";
import { useExportNotice } from "../_shared/useExportNotice";
import { useCaptureActive } from "@/services/audio-recorder/controller";
import { useResultView, CompressResult } from "../_shared/ExportResults";
import { ExportTranscription } from "../_shared/ExportTranscription";
import { settled } from "../_shared/settled";

function KeyframePreview({ project, range }: { project: VideoProject; range: Span }) {
  const { t } = useTranslation("recorder");
  const [images, setImages] = useState<string[]>([]);
  const last = project.frames[lowerBound(project.frames, range.end) - 1];
  useEffect(() => {
    let live = true;
    setImages([]);
    const timer = setTimeout(async () => {
      const next: string[] = [];
      for (const at of [range.start, last]) {
        const url = await window.videoTrimmer!.frame({ id: project.id, at, small: true }).catch(() => "");
        if (!live) return;
        next.push(url);
      }
      setImages(next);
    }, 150);
    return () => { live = false; clearTimeout(timer); };
  }, [project.id, range.start, last]);
  return <div className="flex flex-wrap gap-3" data-testid="trim-copy-frames">
    {[range.start, last].map((at, i) => <div key={i} className="flex items-center gap-2">
      <div className="h-14 w-24 overflow-hidden rounded-md bg-muted">{images[i] && <motion.img initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.2 }} className="size-full object-contain" alt={t("trim.frame")} src={images[i]} />}</div>
      <span className="tabular-nums">{i ? t("trim.lastFrame") : t("trim.firstFrame")} · {formatTime(at)}</span>
    </div>)}
  </div>;
}

export const ExportPanel = settled(function ExportPanel({ project, markExtra, review, scope, setScope, draft, commit, busy, setBusy, stop, captions, setAudio, relink }: {
  markExtra: (spans: Span[]) => void; review?: (range: Span) => void;
  relink: () => void; scope: Scope; setScope: (scope: Scope) => void;
  project: VideoProject; draft: VideoDraft; commit: (edit: Edit) => void; setAudio: (value: number | null) => void; busy: boolean; setBusy: (value: boolean) => void; stop: () => void; captions?: Captions;
}) {
  const { t } = useTranslation("recorder");
  const api = window.videoTrimmer!;
  const [kind, setKind] = useState<Mode | "gif">(project.exact ? "exact" : "copy");
  const gif = kind === "gif";
  /** A GIF is cut like a video that is encoded anew. */
  const mode: Mode = gif ? "exact" : kind;
  const [gifWidth, setGifWidth] = useState<Gif["width"]>(480);
  const [gifRate, setGifRate] = useState<Gif["fps"]>(15);
  const { t: mediaText } = useTranslation("media");
  const [quality, setQuality] = useState<"standard" | "high" | "limit">("standard");
  const [limit, setLimit] = useState("50");
  const [size, setSize] = useState<Size>(null);
  const [directory, setDirectory] = useState(project.directory);
  const capturing = useCaptureActive();
  const viewResults = useResultView("video", stop);
  const [job, setJob] = useState<VideoJob | null>(null);
  const [confirmed, setConfirmed] = useState("");
  const total = project.frames[project.frames.length - 1];
  const plans = useMemo(() => planCuts(draft.edit, scope, mode, project.keys, total),
    [draft.edit.parts, draft.edit.favorites, draft.edit.glue, scope === "selection" ? draft.edit.selection.start : 0, scope === "selection" ? draft.edit.selection.end : 0, scope, mode, project.keys, total]);
  const reviews = useMemo(() => captions ? plans.reduce((n, p) => n + reviewCount(captions.cues, p.parts), 0) : 0, [captions, plans]);
  const copy = mode === "copy";
  const signature = JSON.stringify([plans, draft.audio, scope]);
  const checks = useMemo(() => copy ? reviewCopies(plans, draft.edit.parts, captions?.cues) : [], [copy, plans, draft.edit.parts, captions]);
  const [view, setView] = useState<{ signature: string; index: number } | null>(null);
  const selected = checks.length === 1 ? checks[0] : view?.signature === signature ? checks.find(c => c.i === view.index) : undefined;
  const expanded = checks.filter(item => item.extra.length).length;
  useEffect(() => { markExtra(checks.flatMap(item => item.extra)); }, [checks, markExtra]);
  const { look } = draft;
  const issue = copy && plans.length ? isPlain(look) && !draft.edit.fadeIn && !draft.edit.fadeOut && (draft.audio === null || !treated(draft.edit)) ? copyIssue(project, plans, draft.audio) : "look"
    : gif && plans.some(plan => savedLength(plan.parts, look) > GIF_SECONDS * RATE) ? "long" : null;
  /** What the source has and the result will not. */
  const lost = [
    project.audioTracks.length > 1 && t("trim.lostTracks", { count: project.audioTracks.length }),
    project.embedded > 0 && t("trim.lostSubtitles", { count: project.embedded }),
    project.chapters > 0 && t("trim.lostChapters", { count: project.chapters }),
    project.hdr !== "none" && project.hdr + " · " + t("trim.hdrHint"),
  ].filter(Boolean);
  const { parts, glue, names } = draft.edit;
  const pieces = useMemo(() => clips({ parts, glue, names }), [parts, glue, names]);
  const favorites = useMemo(() => favoriteClips(draft.edit), [parts, draft.edit.favorites]);
  const favoriteCount = favorites.length;
  const outputName = useOutputName("video", project.name, gif ? "gif" : "mp4", scope, plans.length,
    scope === "favorites" && favoriteCount === 1 ? favorites[0].name : undefined);
  const srt = useMemo(() => !gif && captions ? plans.filter(p => hasMappedCues(captions.cues, p.parts)).length : undefined, [gif, plans, captions]);
  const invalid = scopeIssue(scope, draft.edit.selection, scope === "favorites" ? favoriteCount : pieces.length);
  const whole = outputSize(look, project), saved = gif ? gifSize(look, project, gifWidth) : outputSize(look, project, size);
  const limited = !gif && !copy && quality === "limit";
  const canLimit = plans.length === 1 && draft.audio !== null;
  const mb = Number(limit);
  const inputValid = Number.isInteger(mb) && mb >= 1 && mb <= 4000;
  const target = limited && inputValid ? cutBudget(project, plans, look, size, draft.audio, mb * 1e6) : undefined;
  const seconds = plans.reduce((sum, p) => sum + (copy ? duration(p.parts) : savedLength(p.parts, look)), 0);
  useEffect(() => {
    let live = true;
    let timer: number;
    const poll = async () => {
      const value = await api.status().catch(() => null);
      if (!live) return;
      setJob(value);
      setBusy(!!value?.running);
      if (value?.running) timer = window.setTimeout(poll, 300);
    };
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [api, busy, setBusy]);
  const trackExport = useExportNotice(VIDEO_TRIMMER_ROUTE, api, job, busy);
  async function output(action: "play") {
    stop();
    try {
      await api.output(action);
    } catch { showToast(t("editor.outputError"), "error"); }
  }
  const chooseDirectory = () => void api.directory().then(value => { if (value) setDirectory(value); })
    .catch(() => showToast(t("export.unwritable"), "error"));
  const startDisabled = (limited && !target?.ok) || !!invalid || !plans.length || !!issue || (copy && confirmed !== signature);
  async function start() {
    if (busy || startDisabled) return;
    stop();
    try {
      const id = await api.start({ ...draft, mode, scope, quality: quality === "limit" ? "standard" : quality,
        ...(target?.ok && { targetBytes: target.budget.bytes }), outputName: outputName.request, size: copy || gif ? null : size, ...gif ? { gif: { width: gifWidth, fps: gifRate } } : {}, confirmed: plans.map(p => p.parts) });
      trackExport(id);
      setJob(null);
      setBusy(true);
      setConfirmed("");
    } catch { showToast(t("export.unknown"), "error"); }
  }
  const many = (job?.files.length ?? 0) > 4, videos = job?.files.filter(file => /\.(mp4|gif)$/i.test(file)).length;
  const delta = (n: number) => (n >= 0 ? "+" : "") + Math.round(n * 1000 / RATE) + " ms";
  return <ToolPanel id={EXPORT_PANEL} icon={Download} title={t("editor.export")} bodyClassName="p-3 text-xs"
    actions={busy ? <Button size="sm" variant="outline" className="tabular-nums" data-testid="trim-cancel" onClick={() => void api.cancel()}>{t("editor.cancel")} · {job?.elapsed ?? 0} s</Button> :
      <Button size="sm" data-testid="trim-export" disabled={startDisabled} onClick={() => void start()}>
        <Download />{t("editor.export")}{!invalid && plans.length > 0 && <> · {formatTime(seconds)}</>}
      </Button>}>
    <div className="flex flex-wrap items-center gap-2">
      <div className="w-80">
        <ToolRadioButtonGroup ariaLabel={t("trim.mode")} value={kind} disabled={busy} onValueChange={setKind} options={[
          { value: "exact", testId: "trim-exact", label: t("trim.exact"), disabled: !project.exact },
          { value: "copy", testId: "trim-copy", label: t("trim.copy"), disabled: !project.copy },
          { value: "gif", testId: "trim-gif", label: t("trim.gif"), disabled: !project.exact },
        ]} />
      </div>
      <Select value={scope} disabled={busy} onValueChange={v => setScope(v as Scope)}>
        <SelectTrigger aria-label={t("editor.scope")} size="sm" data-testid="trim-scope"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{t("editor.all")}</SelectItem>
          <SelectItem value="selection" disabled={!length(draft.edit.selection)}>{t("editor.only")}</SelectItem>
          <SelectItem value="split" disabled={pieces.length < 2}>{t("trim.splitFiles")}</SelectItem>
          {(!!draft.edit.favorites?.length || scope === "favorites") && <SelectItem value="favorites" disabled={!favoriteCount}>{t("favorites.scope", { amount: favoriteCount })}</SelectItem>}
        </SelectContent>
      </Select>
      {!gif && <Select value={String(draft.audio ?? -1)} disabled={busy} onValueChange={value => setAudio(+value < 0 ? null : +value)}>
        <SelectTrigger size="sm" className="max-w-56" data-testid="trim-audio" aria-label={t("trim.audio")}><SelectValue /></SelectTrigger>
        <SelectContent>
          {project.audioTracks.map(a => <SelectItem key={a.index} value={String(a.index)}>{t("trim.audio")} {a.label}</SelectItem>)}
          <SelectItem value="-1">{t("trim.noAudio")}</SelectItem>
        </SelectContent>
      </Select>}
      {gif && <>
        <Select value={String(gifWidth)} disabled={busy} onValueChange={v => setGifWidth(GIF_WIDTHS.find(n => String(n) === v) ?? 480)}>
          <SelectTrigger aria-label={t("trim.gifWidth")} size="sm" data-testid="trim-gif-width"><SelectValue /></SelectTrigger>
          <SelectContent>{GIF_WIDTHS.map(n => <SelectItem key={n} value={String(n)}>{t("trim.gifWidth")} {n}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={String(gifRate)} disabled={busy} onValueChange={v => setGifRate(GIF_RATES.find(n => String(n) === v) ?? 15)}>
          <SelectTrigger aria-label={t("trim.gifRate")} size="sm" data-testid="trim-gif-rate"><SelectValue /></SelectTrigger>
          <SelectContent>{GIF_RATES.map(n => <SelectItem key={n} value={String(n)}>{n} fps</SelectItem>)}</SelectContent>
        </Select>
      </>}
      {!copy && !gif && <Select value={quality} disabled={busy} onValueChange={v => setQuality(v as typeof quality)}>
        <SelectTrigger id="trim-quality" data-testid="trim-quality" aria-label={t("trim.quality")} size="sm"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="standard">{t("trim.standard")}</SelectItem><SelectItem value="high">{t("trim.high")}</SelectItem>
          <SelectItem value="limit" disabled={!canLimit}>{mediaText("limit.toggle")}</SelectItem></SelectContent>
      </Select>}
      {limited && <label className="flex items-center gap-1">
        <Input type="number" min={1} max={4000} step={1} required inputMode="numeric" id="trim-limit-mb" className="h-7 w-24 text-xs"
          data-testid="trim-limit-mb" disabled={busy} aria-label={mediaText("limit.size")} aria-invalid={!inputValid} value={limit}
          onChange={e => setLimit(e.target.value)} /> MB
      </label>}
      {!copy && !gif && <Select value={String(size)} disabled={busy} onValueChange={v => setSize(SIZES.find(n => String(n) === v) ?? null)}>
        <SelectTrigger aria-label={t("look.size")} size="sm" data-testid="trim-size"><SelectValue /></SelectTrigger>
        <SelectContent>{SIZES.filter(n => n === null || n < Math.min(whole.width, whole.height)).map(n => <SelectItem key={n} value={String(n)}>{n === null ? t("look.original_size") : n + "p"}</SelectItem>)}</SelectContent>
      </Select>}
      <Button size="sm" variant="ghost" disabled={busy} className="min-w-0 max-w-full" title={directory}
        onClick={chooseDirectory}>
        <FolderOpen /><span className="truncate">{directory ?? t("editor.folder")}</span>
      </Button>
    </div>
    {limited && !invalid && <p className={"pt-2 text-xs tabular-nums " + (target?.ok ? "text-muted-foreground" : "text-destructive")} data-testid="trim-size-budget">
      {target?.ok ? <>{mediaText("limit.budget", { mb, video: target.budget.videoBitRate / 1000, audio: target.budget.audioBitRate / 1000 })} · {t("cutLimit.hint")}</>
        : !canLimit ? t("cutLimit.single") : !inputValid ? mediaText("limit.size") : mediaText("limit.small")}
    </p>}
    {!invalid && plans.length > 0 && <ExportPreview name={outputName} saved={seconds} srt={srt} expanded={expanded} busy={busy}
      scope={scope === "favorites" ? t("favorites.title") : t(scope === "all" ? "editor.all" : scope === "selection" ? "editor.only" : "trim.splitFiles")} />}
    <div className="space-y-1 pt-3 leading-5 text-muted-foreground">
      {!copy && <p data-testid="trim-result" className="tabular-nums text-foreground">{t("look.result")} {saved.width} × {saved.height}{look.speed !== 100 && ` · ${look.speed / 100}×`}{look.paces.length > 0 && ` · ${t("look.own_speeds", { amount: look.paces.length })}`}{!gif && draft.audio !== null && look.volume !== 100 && ` · ${t("editor.volume")} ${look.volume}%`}</p>}
      <p>{gif ? t("trim.gifHint", { seconds: GIF_SECONDS }) : copy ? t("trim.copyHint") : t("trim.exactHint")}</p>
      {!gif && lost.length > 0 && <p data-testid="trim-lost">{lost.join(" ")}</p>}
      {!!srt && <p>{t("trim.sidecars")}{reviews > 0 && ` ${t("trim.reviewCount", { count: reviews })}`}</p>}
    </div>
    <DialogTransition transitionKey={scope === "split" && pieces.length > 1 ? "pieces" : ""} stageClassName="pt-3">
      {scope === "split" && pieces.length > 1 && <PieceNames pieces={pieces} stem={outputName.stem} extension={gif ? "gif" : "mp4"} lengthOf={(clip, i) => copy ? duration(plans[i]?.parts ?? []) : savedLength(slice(parts, clip.start, clip.end), look)} disabled={busy} onChange={(clip, text) => commit(setName(draft.edit, clip, text))} />}
    </DialogTransition>
    {scope === "favorites" && favorites.length > 1 && <PieceNames pieces={favorites} stem={outputName.stem} extension={outputName.extension}
      lengthOf={(_, i) => {
        const plan = plans[i];
        return !plan ? 0 : copy ? duration(plan.parts) : savedLength(plan.parts, look);
      }}
      disabled={busy} onChange={(clip, text) => {
        commit({ ...draft.edit, favorites: draft.edit.favorites?.map((f, i) => i === clip.index ? { ...f, name: clipName(text) } : f) });
      }} />}
    <DialogTransition transitionKey={invalid ?? (!plans.length || issue ? issue ?? "none" : copy ? "bounds" : "")} stageClassName="space-y-3 pt-3">
      {invalid ? <ExportScopeNotice issue={invalid} reset={() => { setScope("all"); setConfirmed(""); }} /> : !plans.length || issue ? <div role="alert" data-testid="trim-plan-issue" className="flex flex-wrap items-center gap-2 text-amber-700 dark:text-amber-400">
        <p>{issue === "frames" ? t("trim.copyFrames") : issue === "audio" ? t("trim.copyAudio") : issue === "codec" ? t("trim.badAudio") : issue === "look" ? t("look.copy_issue") : issue === "long" ? t("trim.gifLong", { seconds: GIF_SECONDS }) : t("trim.noPlan")}</p>
        {copy && project.exact && <Button size="sm" variant="outline" disabled={busy} data-testid="trim-use-exact"
          onClick={() => { setKind("exact"); setConfirmed(""); }}>{t("trim.useExact")}</Button>}
      </div> : copy ? <>
        <div data-testid="trim-bounds" className="max-h-32 overflow-auto rounded-lg border bg-muted/40 p-2 text-xs tabular-nums">
          {checks.map(({ actual, wanted, i, deleted, overlap, captions: crossed }) => <button type="button"
            data-testid="trim-review-row" data-index={i} key={i} aria-pressed={selected?.i === i}
            className="block w-full rounded-md p-1.5 text-left hover:bg-muted aria-pressed:bg-muted" onClick={() => setView({ signature, index: i })}>
            <span className="font-medium">#{i + 1} · </span>{formatTime(wanted.start)} – {formatTime(wanted.end)} → <strong>{formatTime(actual.start)} – {formatTime(actual.end)}</strong>
            {"  ("}{delta(actual.start - wanted.start)} / {delta(actual.end - wanted.end)}{")"}
            <span className="ml-2 text-amber-700 dark:text-amber-400">{[deleted > 0 && t("boundary.deleted", { time: formatTime(deleted) }),
              overlap && t("boundary.overlap"), crossed && t("boundary.captions")].filter(Boolean).join(" · ")}</span>
            <span className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-[var(--tool-media)]" aria-hidden>
              {[wanted.start - actual.start, wanted.end - wanted.start, actual.end - wanted.end].map((width, index) =>
                <span key={index} className={index === 1 ? "" : "bg-amber-400 bg-[repeating-linear-gradient(135deg,transparent_0_3px,rgba(0,0,0,.25)_3px_5px)]"}
                  style={{ width: width / length(actual) * 100 + "%" }} />)}
            </span>
          </button>)}
        </div>
        {expanded > 0 && <div className="flex flex-wrap items-center gap-2 text-amber-700 dark:text-amber-400">
          <span>{t("boundary.summary", { amount: expanded })}</span>
          {project.exact ? <Button variant="outline" size="sm" disabled={busy} onClick={() => { setKind("exact"); setConfirmed(""); }}>{t("trim.useExact")}</Button>
            : <span>{t("boundary.copyOnly")}</span>}
        </div>}
        {selected && <div className="flex flex-wrap items-center gap-2">
          <KeyframePreview key={selected.i} project={project} range={selected.actual} />
          {(["start", "end"] as const).map(side => {
            const at = selected.wanted[side];
            return <Button key={side} size="sm" disabled={!review || busy} variant="outline" data-testid={"trim-review-" + side}
              onClick={() => review?.({ start: Math.max(selected.actual.start, at - Math.round(RATE * 1.5)), end: Math.min(selected.actual.end, at + Math.round(RATE * 1.5)) })}>
              <Play />{t(side === "start" ? "boundary.start" : "boundary.end")}
            </Button>;
          })}
        </div>}
        <label className="flex w-fit cursor-pointer items-center gap-2 pb-px pl-px"><Checkbox data-testid="trim-confirm" checked={confirmed === signature} disabled={busy}
          onCheckedChange={value => setConfirmed(value === true ? signature : "")} />{t("trim.confirm")}</label>
      </> : null}
    </DialogTransition>
    <DialogTransition transitionKey={busy ? "busy" : job?.failure ? "failure" : job?.cancelled ? "cancelled" : job?.files.join() ?? ""} stageClassName="pt-3">
      {busy ? <JobBar value={job?.progress ?? 0} label={t(job?.correcting ? "cutLimit.correcting" : "editor.export")} />
        : job?.failure ? <ExportFailureNotice problem={job.problem} directory={chooseDirectory} retry={startDisabled ? undefined : start}
          exact={copy && project.exact ? () => { setKind("exact"); setConfirmed(""); } : undefined}
          relink={() => { stop(); void api.save(draft).then(relink).catch(() => showToast(t("editor.saveError"), "error")); }} />
        : job?.cancelled ? <p role="status">{t("editor.cancelled")}</p>
        : job?.files.length ? <div data-testid="trim-outputs" className="flex flex-wrap items-center gap-1 border-t pt-2.5">
          <DoneMark />
          {many && <Button className="min-w-0 max-w-full" variant="ghost" size="sm" title={job.files.join("\n")}
            onClick={() => void api.reveal(0).catch(() => showToast(t("editor.outputError"), "error"))}><FolderOpen />{t("editor.saved_pieces", { count: job.files.length })}</Button>}
          {!many && job.files.map((file, i) => <Button className="min-w-0 max-w-full" variant="ghost" size="sm" key={file} title={t("item.reveal")}
            onClick={() => void api.reveal(i).catch(() => showToast(t("editor.outputError"), "error"))}><FolderOpen /><span className="truncate">{file}</span></Button>)}
          <span className="ml-auto tabular-nums text-muted-foreground">{job.elapsed} s</span>
          {videos === 1 && <Button size="sm" variant="ghost" data-testid="trim-output-play" disabled={capturing} onClick={() => void output("play")}><Play />{t("item.play")}</Button>}
          {job.id && <Button variant="ghost" size="sm" data-testid="view-export" onClick={() => viewResults(job.id!)}>{t("results.view")}</Button>}
          {job.transcription && <ExportTranscription key={job.transcription.id} tool="video" batch={job.transcription} api={api} stop={stop} />}
          {job.id && videos === 1 && /\.mp4$/i.test(job.files[0]) && <CompressResult id={job.id} api={api} stop={stop} />}
        </div> : null}
    </DialogTransition>
  </ToolPanel>;
});
