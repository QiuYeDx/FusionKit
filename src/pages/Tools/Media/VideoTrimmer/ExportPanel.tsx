import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { motion } from "motion/react";
import { Download, FolderOpen, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { clips, duration, formatTime, length, RATE, setName, slice, treated, type Edit, type Span } from "@/audio-editor/timeline";
import { copyIssue, lowerBound, reviewCount, planCuts, type Captions, type Mode, type Scope } from "@/media-editing/timeline";
import { savedLength } from "@/media-editing/pace";
import { scopeIssue } from "@/media-editing/export-plan";
import { ExportScopeNotice, useExportScope } from "../_shared/ExportScopeNotice";
import { ExportFailureNotice } from "../_shared/ExportFailureNotice";
import type { VideoDraft, VideoJob, VideoProject } from "@/media-editing/contract";
import { GIF_RATES, GIF_SECONDS, GIF_WIDTHS, gifSize, isPlain, outputSize, SIZES, type Gif, type Size } from "@/media-editing/look";
import { EXPORT_PANEL } from "../_shared/ExportJump";
import { PieceNames } from "../_shared/PieceNames";
import { showToast } from "@/utils/toast";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { Checkbox } from "@/components/ui/checkbox";
import { DoneMark, JobBar } from "../_shared/controls";
import { ToolPanel } from "../../_shared/ui/ToolPanel";
import { ToolRadioButtonGroup } from "../../_shared/ui/ToolRadioButtonGroup";
import { VIDEO_TRIMMER_ROUTE } from "@/constants/router";
import { useExportNotice } from "../_shared/useExportNotice";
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

export const ExportPanel = settled(function ExportPanel({ project, draft, commit, busy, setBusy, stop, captions, setAudio, relink }: {
  relink: () => void;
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
  const [scope, setScope] = useExportScope("video", draft.id);
  const [quality, setQuality] = useState<"standard" | "high">("standard");
  const [size, setSize] = useState<Size>(null);
  const [directory, setDirectory] = useState(project.directory);
  const [job, setJob] = useState<VideoJob | null>(null);
  const [confirmed, setConfirmed] = useState("");
  const total = project.frames[project.frames.length - 1];
  const plans = useMemo(() => planCuts(draft.edit, scope, mode, project.keys, total),
    [draft.edit.parts, draft.edit.glue, scope === "selection" ? draft.edit.selection.start : 0, scope === "selection" ? draft.edit.selection.end : 0, scope, mode, project.keys, total]);
  const reviews = useMemo(() => captions ? plans.reduce((n, p) => n + reviewCount(captions.cues, p.parts), 0) : 0, [captions, plans]);
  const copy = mode === "copy";
  const signature = JSON.stringify([plans, draft.audio, scope]);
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
  const invalid = scopeIssue(scope, draft.edit.selection, pieces.length);
  const whole = outputSize(look, project), saved = gif ? gifSize(look, project, gifWidth) : outputSize(look, project, size);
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
  useExportNotice(VIDEO_TRIMMER_ROUTE, busy, () => api.status());
  async function output(action: "play") {
    stop();
    try {
      await api.output(action);
    } catch { showToast(t("editor.outputError"), "error"); }
  }
  const chooseDirectory = () => void api.directory().then(value => { if (value) setDirectory(value); })
    .catch(() => showToast(t("export.unwritable"), "error"));
  const startDisabled = !!invalid || !plans.length || !!issue || (copy && confirmed !== signature);
  async function start() {
    if (busy || startDisabled) return;
    stop();
    try {
      await api.start({ ...draft, mode, scope, quality, size: copy || gif ? null : size, ...gif ? { gif: { width: gifWidth, fps: gifRate } } : {}, confirmed: plans.map(p => p.parts) });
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
        <SelectTrigger aria-label={t("trim.quality")} size="sm"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="standard">{t("trim.standard")}</SelectItem><SelectItem value="high">{t("trim.high")}</SelectItem></SelectContent>
      </Select>}
      {!copy && !gif && <Select value={String(size)} disabled={busy} onValueChange={v => setSize(SIZES.find(n => String(n) === v) ?? null)}>
        <SelectTrigger aria-label={t("look.size")} size="sm" data-testid="trim-size"><SelectValue /></SelectTrigger>
        <SelectContent>{SIZES.filter(n => n === null || n < Math.min(whole.width, whole.height)).map(n => <SelectItem key={n} value={String(n)}>{n === null ? t("look.original_size") : n + "p"}</SelectItem>)}</SelectContent>
      </Select>}
      <Button size="sm" variant="ghost" disabled={busy} className="min-w-0 max-w-full" title={directory}
        onClick={chooseDirectory}>
        <FolderOpen /><span className="truncate">{directory ?? t("editor.folder")}</span>
      </Button>
    </div>
    <div className="space-y-1 pt-3 leading-5 text-muted-foreground">
      {!copy && <p data-testid="trim-result" className="tabular-nums text-foreground">{t("look.result")} {saved.width} × {saved.height}{look.speed !== 100 && ` · ${look.speed / 100}×`}{look.paces.length > 0 && ` · ${t("look.own_speeds", { amount: look.paces.length })}`}{!gif && draft.audio !== null && look.volume !== 100 && ` · ${t("editor.volume")} ${look.volume}%`}</p>}
      <p>{gif ? t("trim.gifHint", { seconds: GIF_SECONDS }) : copy ? t("trim.copyHint") : t("trim.exactHint")}</p>
      {!gif && lost.length > 0 && <p data-testid="trim-lost">{lost.join(" ")}</p>}
      {captions && !gif && <p>{t("trim.sidecars")}{reviews > 0 && ` ${t("trim.reviewCount", { count: reviews })}`}</p>}
    </div>
    <DialogTransition transitionKey={scope === "split" && pieces.length > 1 ? "pieces" : ""} stageClassName="pt-3">
      {scope === "split" && pieces.length > 1 && <PieceNames pieces={pieces} stem={project.name.replace(/\.[^.]+$/, "") + "-裁剪"} extension={gif ? "gif" : "mp4"} lengthOf={copy ? undefined : clip => savedLength(slice(parts, clip.start, clip.end), look)} disabled={busy} onChange={(clip, text) => commit(setName(draft.edit, clip, text))} />}
    </DialogTransition>
    <DialogTransition transitionKey={invalid ?? (!plans.length || issue ? issue ?? "none" : copy ? "bounds" : "")} stageClassName="space-y-3 pt-3">
      {invalid ? <ExportScopeNotice issue={invalid} reset={() => { setScope("all"); setConfirmed(""); }} /> : !plans.length || issue ? <div role="alert" data-testid="trim-plan-issue" className="flex flex-wrap items-center gap-2 text-amber-700 dark:text-amber-400">
        <p>{issue === "frames" ? t("trim.copyFrames") : issue === "audio" ? t("trim.copyAudio") : issue === "codec" ? t("trim.badAudio") : issue === "look" ? t("look.copy_issue") : issue === "long" ? t("trim.gifLong", { seconds: GIF_SECONDS }) : t("trim.noPlan")}</p>
        {copy && project.exact && <Button size="sm" variant="outline" disabled={busy} data-testid="trim-use-exact"
          onClick={() => { setKind("exact"); setConfirmed(""); }}>{t("trim.useExact")}</Button>}
      </div> : copy ? <>
        <div data-testid="trim-bounds" className="max-h-32 overflow-auto rounded-lg border bg-muted/40 p-2 text-xs tabular-nums">
          {plans.map(({ parts: [actual], wanted: [wanted] }, i) => <div key={i} className="py-1">
            {formatTime(wanted.start)} – {formatTime(wanted.end)} → <strong>{formatTime(actual.start)} – {formatTime(actual.end)}</strong>
            {"  ("}{delta(actual.start - wanted.start)} / {delta(actual.end - wanted.end)}{")"}
          </div>)}
        </div>
        {plans.length === 1 && <KeyframePreview project={project} range={plans[0].parts[0]} />}
        <label className="flex w-fit cursor-pointer items-center gap-2 pb-px pl-px"><Checkbox data-testid="trim-confirm" checked={confirmed === signature} disabled={busy}
          onCheckedChange={value => setConfirmed(value === true ? signature : "")} />{t("trim.confirm")}</label>
      </> : null}
    </DialogTransition>
    <DialogTransition transitionKey={busy ? "busy" : job?.failure ? "failure" : job?.cancelled ? "cancelled" : job?.files.join() ?? ""} stageClassName="pt-3">
      {busy ? <JobBar value={job?.progress ?? 0} label={t("editor.export")} />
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
          {videos === 1 && <Button size="sm" variant="ghost" data-testid="trim-output-play" onClick={() => void output("play")}><Play />{t("item.play")}</Button>}
          {job.transcription && <ExportTranscription key={job.transcription.id} tool="video" batch={job.transcription} api={api} stop={stop} />}
        </div> : null}
    </DialogTransition>
  </ToolPanel>;
});
