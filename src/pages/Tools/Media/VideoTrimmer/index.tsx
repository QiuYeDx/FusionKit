import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BetweenVerticalStart, ChevronLeft, ChevronRight, Eye, Film as FilmIcon, FolderOpen, LoaderCircle, Redo2, RotateCcw, Scissors, Trash2, Undo2 } from "lucide-react";
import { cut, duration, formatTime, initialEdit, length, MAX_PARTS, point, RATE, treated, type Cut, type Edit, type Span } from "@/audio-editor/timeline";
import type { Recent, VideoOpening, VideoProject } from "@/media-editing/contract";
import { activeCue, addFavorites, snap, sourceAt } from "@/media-editing/timeline";
import { Button } from "@/components/ui/button";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";
import { isShownLayer } from "@/lib/layers";
import { cn } from "@/lib/utils";
import { showToast } from "@/utils/toast";
import { useCaptureActive } from "@/services/audio-recorder/controller";
import { TOOL_META } from "../../_shared/toolMeta";
import ToolPageHeader from "../../_shared/ToolPageHeader";
import { ToolDetailLayout } from "../../_shared/ui/ToolDetailLayout";
import { useToolFileDropTarget } from "../../_shared/ui/ToolFileDropScope";
import { ToolFilePickerSurface } from "../../_shared/ui/ToolFilePickerSurface";
import { ToolPanel } from "../../_shared/ui/ToolPanel";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";
import { isMacRecorder } from "../AudioRecorder/labels";
import { Arrive, ShortcutHints } from "../_shared/controls";
import { ExportResults } from "../_shared/ExportResults";
import { ExportJump } from "../_shared/ExportJump";
import { relinkExportScope } from "../_shared/ExportScopeNotice";
import { PlayIcon, SelectionBar } from "../_shared/SelectionBar";
import { RecentButton, RecentPanel, useRecentEdits } from "../_shared/RecentEdits";
import { UnsupportedTool } from "../_shared/UnsupportedTool";
import { PausePanel } from "../AudioEditor/PausePanel";
import type { Reader } from "../AudioEditor/peaks";
import { SoundPanel } from "../AudioEditor/SoundPanel";
import { useSound } from "../AudioEditor/useSound";
import { usePauses, type Pause } from "../AudioEditor/usePauses";
import { Waveform, type FilmProps } from "../AudioEditor/Waveform";
import { paceOf, setPace } from "@/media-editing/pace";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { isPlain, PLAIN, samePicture, SPEEDS, type Crop, type Look } from "@/media-editing/look";
import { LookBar, ratioOf, type Shape } from "./LookBar";
import { CaptionPanel } from "./CaptionPanel";
import { Favorites } from "./Favorites";
import { useExportScope } from "../_shared/ExportScopeNotice";
import { ExportPanel } from "./ExportPanel";
import { Film } from "./Film";
import { usePreview } from "./Preview";

export default function VideoTrimmer() {
  const { t } = useTranslation("recorder");
  const api = typeof window !== "undefined" ? window.videoTrimmer : undefined;
  const [project, setProject] = useState<VideoProject | null>(null);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(!!api?.supported);
  const [stage, setStage] = useState<VideoOpening | null>(null);
  const [failure, setFailure] = useState<VideoOpening["issue"]>();
  const [cancelling, setCancelling] = useState(false);
  useEffect(() => {
    if (!loading || !api?.supported) return;
    let current = true;
    setFailure(undefined);
    setCancelling(false);
    let timer: number;
    const poll = async () => {
      const next = await api.opening().catch(() => null);
      if (!current) return;
      setStage(next?.issue ? null : next);
      timer = window.setTimeout(poll, 250);
    };
    void poll();
    return () => { current = false; clearTimeout(timer); setStage(null); };
  }, [api, loading]);
  async function failed(relink: boolean) {
    const problem = await api?.opening().catch(() => null);
    if (problem?.issue !== "cancelled") setFailure(problem?.issue ?? (relink ? "source" : "unknown"));
    return problem?.issue;
  }
  useEffect(() => {
    if (!api?.supported) return;
    let live = true;
    void api.resume().then(async p => {
      if (!live) return;
      if (p === "missing") {
        const state = await api.opening().catch(() => null);
        if (!live || state?.issue === "cancelled") return;
        if (state?.issue && state.issue !== "source" && state.issue !== "unknown") setFailure(state.issue);
        else setMissing(true);
      } else setProject(p);
    }).catch(() => { if (live) setMissing(true); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [api]);

  async function open(file?: File, relink = false) {
    if (!api || busy || loading) return;
    setLoading(true);
    try {
      const value = file ? await api.drop(file) : await api.pick(relink);
      if (value) {
        if (relink && project) relinkExportScope("video", project.id, value.id);
        setProject(value); setMissing(false);
      }
    } catch { await failed(relink); }
    finally { setLoading(false); }
  }
  const edits = useRecentEdits(api, project?.id);
  async function reopen({ key, missing: relink }: Recent) {
    if (!api || busy || loading) return;
    setLoading(true);
    try {
      const value = await api.reopen({ key, relink });
      if (value) { setProject(value); setMissing(false); }
    } catch {
      const reason = await failed(relink);
      if (reason === "source" || reason === "unknown") edits.lost(key);
    } finally { setLoading(false); }
  }
  const { dropProps, dragging } = useToolFileDropTarget({
    pageWide: true, label: t("trim.drop"), disabled: !api?.supported || busy || loading,
    onDrop: e => {
      if (e.dataTransfer.files.length !== 1) { showToast(t("editor.single"), "error"); return; }
      void open(e.dataTransfer.files[0]);
    },
  });
  const header = <ToolPageHeader meta={TOOL_META.videoTrimmer} title={t("trim.title")} description={t("trim.description")}
    right={api?.supported ? <>
      <ExportResults api={api} tool="video" />
      {project && <>
      <RecentButton edits={edits} icon={<FilmIcon />} disabled={busy || loading} open={item => void reopen(item)} />
      <ExportJump disabled={loading} />
      <Button size="sm" variant="outline" data-testid="trim-open" disabled={busy || loading} onClick={() => void open()}>
        {loading ? <LoaderCircle className="animate-spin" /> : <FolderOpen />}{t("editor.open")}
      </Button>
      </>}
    </> : null} />;
  return <div data-testid="video-trimmer" {...dropProps}>
    <ToolDetailLayout header={header} aside={null} asideClassName="hidden" className="lg:[&>div.grid]:grid-cols-1">
      {loading && stage && api && <div data-testid="trim-opening" data-stage={stage.stage} role="status" className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3 text-xs">
        <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" />
        <span className="flex-1 tabular-nums">{stage.stage === "index" ? t("loading.index", { frames: stage.frames.toLocaleString() }) :
          t(stage.stage === "preview" ? "loading.preview" : "loading.probe")}</span>
        <Button size="sm" variant="outline" data-testid="trim-cancel-open" disabled={cancelling}
          onClick={() => { setCancelling(true); void api.cancelOpening(stage.id).catch(() => setCancelling(false)); }}>{t("monitor.cancel")}</Button>
      </div>}
      {failure && <p role="alert" className="px-1 text-xs text-destructive" data-testid="trim-open-problem">{t(failure === "budget" ? "loading.budget" :
        failure === "codec" ? "loading.codec" : failure === "timestamps" ? "loading.timestamps" : failure === "source" ? "editor.wrong" : "trim.openError")}</p>}
      {!api?.supported ? <UnsupportedTool /> : !project ? <>
        {missing && <div className="flex items-center gap-3 text-sm" role="alert">
          {t("editor.missing")}<Button variant="outline" size="sm" disabled={loading} onClick={() => void open(undefined, true)}>{t("editor.relink")}</Button>
        </div>}
        <ToolFilePickerSurface layout="stacked" className="py-14" data-testid="trim-picker" title={t("trim.drop")}
          description={t("trim.types")} icon={<FilmIcon />} actionLabel={loading ? t("trim.indexing") : t("editor.open")}
          disabled={loading} dragging={dragging} onSelect={() => void open()} />
        <RecentPanel edits={edits} icon={<FilmIcon />} disabled={loading} open={item => void reopen(item)} />
      </> : <Arrive key={project.id}><Workspace project={project} busy={busy} setBusy={setBusy} relink={() => void open(undefined, true)} /></Arrive>}
    </ToolDetailLayout>
  </div>;
}

type Step = { edit: Edit; look: Look };
const readTrack: Reader["peaks"] = ({ id, track, block }) => window.videoTrimmer!.peaks({ id, track, block });

function Workspace({ project, busy, setBusy, relink }: { project: VideoProject; busy: boolean; setBusy: (v: boolean) => void; relink: () => void }) {
  const { t } = useTranslation("recorder");
  const api = window.videoTrimmer!;
  const [edit, setEdit] = useState(project.edit);
  const [scope, setScope] = useExportScope("video", project.id);
  function collect(ranges: Span[]) {
    const next = addFavorites(edit, ranges);
    if (!next) { showToast(t("favorites.limit"), "error"); return; }
    if (next.favorites.length === (edit.favorites?.length ?? 0)) { showToast(t("favorites.duplicate")); return; }
    commit(next);
    showToast(t("favorites.saved", { amount: next.favorites.length - (edit.favorites?.length ?? 0) }), "success");
  }
  const [audio, setAudio] = useState(project.audio);
  const [captions, setCaptions] = useState(project.captions);
  const [saveError, setSaveError] = useState(false);
  const [look, setLook] = useState(project.look);
  const [extra, setExtra] = useState<Span[]>([]);
  const [cropping, setCroppingState] = useState(false);
  const [shape, setShape] = useState<Shape>("free");
  /** The look before the hand took hold of the crop, to undo the whole move at once. */
  const held = useRef<Look | null>(null);
  const { id, frames } = project;
  const whole = frames[frames.length - 1];
  const total = duration(edit.parts);
  const draft = useMemo(() => ({ id, edit, audio, look }), [id, edit, audio, look]);
  // Only what the timeline draws: its pictures must not redraw for anything else.
  const waveDraft = useMemo(() => ({ id, track: project.audio ?? 0, edit }), [id, project.audio, edit]);
  const recording = useCaptureActive();
  const [comparing, setComparing] = useState(false);
  const original = comparing && treated(edit);
  const preview = usePreview(project, draft, recording, original);
  const { undo, redo } = useRef({ undo: [] as Step[], redo: [] as Step[] }).current;
  const latest = useRef(draft);
  latest.current = draft;
  // Publish the initial draft immediately, before a quick open of Recent can read the previous list.
  const prevParts = useRef<Edit["parts"] | null>(null);
  useEffect(() => {
    const save = () => void api.save({ id, edit, audio, look }).then(() => setSaveError(false), () => setSaveError(true));
    if (edit.parts !== prevParts.current) { prevParts.current = edit.parts; save(); return; }
    const timer = setTimeout(save, 80);
    return () => clearTimeout(timer);
  }, [api, id, edit, audio, look]);
  useEffect(() => () => { void api.save(latest.current).catch(() => undefined); }, [api]);

  const align = (at: number, step = 0) => snap(edit.parts, frames, at, step);
  const cursor = align(preview.cursor);
  function change(next: Edit) {
    const { selection } = next;
    setEdit({ ...next, cursor: align(next.cursor), selection: { start: align(selection.start), end: align(selection.end) } });
  }
  function commit(next: Edit) {
    if (next.parts.length > MAX_PARTS) { showToast(t("trim.noPlan"), "error"); return; }
    preview.stop();
    remember(look);
    setEdit(next);
  }
  function remember(before: Look) {
    undo.push({ edit, look: before });
    if (undo.length > 100) undo.shift();
    redo.length = 0;
  }
  function changeLook(next: Look) {
    // A held shape would no longer be the one on the screen.
    if (next.rotate !== look.rotate) setShape("free");
    remember(look);
    setLook(next);
  }
  function changePace(value: string) {
    const next = setPace(look, edit.parts, edit.selection, value === "whole" ? null : +value);
    if (next) changeLook(next); else showToast(t("look.too_many_speeds"), "error");
  }
  function crop(next: Crop | null, done: boolean) {
    held.current ??= look;
    if (done) {
      if (JSON.stringify(held.current.crop) !== JSON.stringify(next)) remember(held.current);
      held.current = null;
    }
    setLook({ ...look, crop: next });
  }
  function setCropping(on: boolean) {
    preview.stop();
    setCroppingState(on);
  }
  function restore(from: Step[], to: Step[]) {
    const prev = from.pop();
    if (!prev) return;
    preview.stop();
    to.push({ edit, look });
    setEdit(prev.edit);
    setLook(prev.look);
  }
  // Without sound there are no pauses to find; the hook then just stays closed.
  const alignTo = useCallback((parts: Span[], at: number) => snap(parts, frames, at), [frames]);
  const reader = { id, track: audio ?? -1, peaks: readTrack };
  const deaf = busy || recording || audio === null;
  const pauses = usePauses(reader, edit, deaf, alignTo, captions);
  const sound = useSound(reader, edit, commit, deaf);
  const gains = sound.curve?.gains ?? null;
  useEffect(() => { preview.player()?.setCurve(gains); }, [preview.player, gains]);
  function hearPause({ remove }: Pause, ended?: () => void) {
    setCropping(false);
    const { start, end } = remove;
    setEdit({ ...edit, selection: remove, cursor: start });
    // A second and a half on either side of the cut, on the timeline without it.
    preview.play({ start: align(Math.max(0, start - 1.5 * RATE)), end: align(Math.min(total, end + 1.5 * RATE)) - length(remove) }, remove, ended);
  }
  const stage = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotionPreference();
  // The picture has grown by then; all of it must be in reach.
  useEffect(() => {
    if (!cropping) return;
    const timer = setTimeout(() => stage.current?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" }), reduce ? 0 : 310);
    return () => clearTimeout(timer);
  }, [cropping, reduce]);
  async function shoot() {
    preview.stop();
    setEdit({ ...edit, cursor });
    // At the very end the last frame is meant.
    const at = Math.min(preview.reviewFrame ?? source, frames[frames.length - 2]);
    try { showToast(t("look.shot", { name: await api.snapshot({ id, at, look }) }), "success"); }
    catch { showToast(t("look.shot_error"), "error"); }
  }
  function mark(side: "start" | "end", value: number) {
    preview.stop();
    const at = align(value);
    const selection = side === "start" ? { start: at, end: Math.max(at, edit.selection.end) }
      : { start: Math.min(edit.selection.start, at), end: at };
    setEdit({ ...edit, selection, cursor: at });
  }
  function step(delta: number) {
    preview.stop();
    setEdit({ ...edit, cursor: align(cursor, delta) });
  }
  function apply(action: Cut) {
    const next = cut({ ...edit, cursor }, action);
    if (next) commit(next);
  }
  function toggle() {
    if (preview.playing) { preview.stop(); setEdit({ ...edit, cursor }); }
    else if (!busy) { setCroppingState(false); preview.play(); }
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.repeat || e.altKey ||
        (e.target instanceof Element && e.target.closest("input,select,textarea,[contenteditable=true],[role=combobox]")) ||
        Array.from(document.querySelectorAll('[role=dialog],[role=alertdialog],[role=menu],[role=listbox]')).some(isShownLayer)) return;
      if (e.ctrlKey || e.metaKey) {
        if (e.code !== "KeyZ") return;
        if (e.shiftKey) restore(redo, undo); else restore(undo, redo);
      } else if (cropping && (e.key === "Escape" || e.key === "Enter")) setCropping(false);
      else if (e.code === "KeyC" && !busy) setCropping(!cropping);
      else if (e.code === "Space") toggle();
      else if (e.code === "KeyI") mark("start", cursor);
      else if (e.code === "KeyO") mark("end", cursor);
      else if (e.code === "KeyS") apply("split");
      else if (e.code === "KeyB" && audio !== null && treated(edit)) setComparing(!original);
      // The delete key of a Mac keyboard is Backspace.
      else if (e.key === "Delete" || e.key === "Backspace") apply("delete");
      else if (e.key === "ArrowLeft" || e.key === "ArrowRight") step(e.key === "ArrowLeft" ? -1 : 1);
      // What is going on ends first; only then does Escape leave the page.
      else if (e.key === "Escape" && preview.playing) toggle();
      else if (e.key === "Escape" && length(edit.selection)) setEdit({ ...edit, selection: point(cursor) });
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const source = sourceAt(edit.parts, cursor);
  const currentCue = captions && (cursor < total || preview.reviewFrame !== null) ? activeCue(captions.cues, preview.reviewFrame ?? source) : undefined;
  const mod = isMacRecorder() ? "⌘" : "Ctrl";
  const pace = useMemo(() => paceOf(look, edit.parts, edit.selection), [look, edit.parts, edit.selection]);
  const labels = useMemo(() => look.paces.map(({ start, end, speed }) => ({ start, end, text: speed / 100 + "×" })), [look.paces]);
  const blocked = !preview.playable || recording || busy;
  // The pictures of the timeline follow once the crop is let go.
  const [filmLook, setFilmLook] = useState(look);
  useEffect(() => { if (!held.current && !samePicture(filmLook, look)) setFilmLook({ ...PLAIN, crop: look.crop, rotate: look.rotate, flip: look.flip }); }, [filmLook, look]);
  const { mode, player } = preview;
  const film = useCallback((props: FilmProps) => <Film project={project} parts={edit.parts} look={filmLook} mode={mode} player={player} {...props} />, [project, edit.parts, filmLook, mode, player]);
  return <>
    <ToolPanel icon={FilmIcon} title={<span title={project.name}>{project.name}</span>} badge={<span className="text-xs tabular-nums text-muted-foreground">{t("editor.original")} {formatTime(whole)}</span>}
      actions={<>
        <span className="mr-1 text-xs text-muted-foreground">{project.width} × {project.height} · {project.codec.toUpperCase()} · {project.vfr ? "VFR" : Number(project.fps.toFixed(2)) + " fps"}</span>
        <StudioIconButton data-testid="trim-undo" label={t("editor.undo")} disabled={!undo.length} onClick={() => restore(undo, redo)}><Undo2 /></StudioIconButton>
        <StudioIconButton data-testid="trim-redo" label={t("editor.redo")} disabled={!redo.length} onClick={() => restore(redo, undo)}><Redo2 /></StudioIconButton>
        <StudioIconButton label={t("trim.reset")} disabled={edit.parts.length === 1 && total === whole && isPlain(look) && !treated(edit) && !edit.fadeIn && !edit.fadeOut} onClick={() => { commit(initialEdit(whole)); setLook(PLAIN); }}><RotateCcw /></StudioIconButton>
      </>}
      footer={<ShortcutHints items={[
        [["Space"], t("editor.key_play")], [["←", "→"], t("trim.key_frame")], [["I", "O"], t("editor.key_mark")], [["S"], t("editor.split")], [["C"], t("look.crop")],
        [[isMacRecorder() ? "⌫" : "Delete"], t("editor.delete")], [[mod, "Z"], t("editor.undo")], [[mod, t("editor.key_wheel")], t("editor.key_zoom")], ...(audio !== null && treated(edit) ? [[["B"], t("sound.compare")] as [string[], string]] : []),
      ]}>{t("editor.autosaved")}</ShortcutHints>}>
      {/* Cropping takes the whole width: a tall picture would be too small to work on beside the captions. */}
      <div className={cn("grid gap-y-3 p-3 transition-[grid-template-columns,column-gap] duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none", cropping ? "gap-x-0 md:grid-cols-[1fr_0fr]" : "gap-x-3 md:grid-cols-[1fr_1fr]")}>
        <div ref={stage} className="relative min-w-0 scroll-my-14 self-center">
          {preview.media(toggle, blocked, { on: cropping, ratio: ratioOf(shape, project, look), change: crop, done: () => setCropping(false) })}
          {currentCue && !cropping && <div className="pointer-events-none absolute inset-x-3 bottom-9 line-clamp-3 text-center text-sm text-white"><span className="rounded-sm bg-black/75 box-decoration-clone px-1.5 py-0.5">{currentCue.text}</span></div>}
        </div>
        <div inert={cropping} className={cn("relative min-w-0 overflow-hidden transition-opacity md:min-h-[220px]", cropping ? "opacity-0 duration-100 max-md:hidden" : "duration-300")}>
          <CaptionPanel side track={audio ?? (project.audioTracks.length === 1 ? project.audioTracks[0].index : null)} saveDraft={() => api.save(draft)} collect={collect} hear={blocked ? undefined : (range, done) => { setCropping(false); preview.play(range, undefined, done); }} id={id} api={api} captions={captions} setCaptions={setCaptions} streams={project.subtitles} cue={currentCue} playing={preview.playing} sourceHasAudio={project.audioTracks.length > 0}
            edit={edit} commit={commit} change={change} frames={frames} tempo={look} disabled={busy} stop={preview.stop} />
        </div>
      </div>
      <LookBar picture={project} look={look} commit={changeLook} cropping={cropping} setCropping={setCropping} shape={shape} setShape={setShape} sound={audio !== null} disabled={busy} shoot={() => void shoot()}
        fades={{ in: edit.fadeIn / RATE, out: edit.fadeOut / RATE }} setFade={(side, seconds) => commit({ ...edit, [side === "in" ? "fadeIn" : "fadeOut"]: Math.round(seconds * RATE) })} />
      <div className="border-t px-4 pt-3 pb-1.5">
        <Waveform draft={waveDraft} extra={extra} marks={pauses.marks} labels={labels} change={change} cursor={cursor} paused={busy} stop={preview.stop} film={film} stepFrame={align}
          leading={<div className="flex items-center gap-1">
            <Button size="sm" className="min-w-[76px]" data-testid="trim-play" disabled={blocked} onClick={toggle}>
              <PlayIcon playing={preview.playing} />{preview.playing ? t("editor.pause") : t("editor.play")}
            </Button>
            <StudioIconButton data-testid="trim-prev" label={t("trim.prev")} disabled={cursor <= 0} onClick={() => step(-1)}><ChevronLeft /></StudioIconButton>
            <StudioIconButton data-testid="trim-next" label={t("trim.next")} disabled={cursor >= total} onClick={() => step(1)}><ChevronRight /></StudioIconButton>
          </div>}
          actions={<span className="mr-2 flex items-center gap-1.5 text-[11px] text-muted-foreground"><i aria-hidden className="size-1.5 rotate-45 bg-[var(--tool-media)]" />{t("trim.keys")} {project.keys.length}</span>} />
      </div>
      <SelectionBar selection={edit.selection} mark={mark} clear={() => setEdit({ ...edit, selection: point(cursor) })}>
        <label className={cn("mr-1 flex items-center gap-1.5 text-xs text-muted-foreground transition-opacity duration-200", !length(edit.selection) && "opacity-45")}>{t("look.selection_speed")}
          <Select value={pace === undefined ? "" : String(pace ?? "whole")} disabled={busy || !length(edit.selection)} onValueChange={changePace}>
            <SelectTrigger size="sm" data-testid="trim-pace" className="text-xs tabular-nums text-foreground"><SelectValue placeholder="—" /></SelectTrigger>
            <SelectContent><SelectItem value="whole">{t("look.as_whole")}</SelectItem>{SPEEDS.map(value => <SelectItem key={value} value={String(value)}>{value / 100}×</SelectItem>)}</SelectContent>
          </Select>
        </label>
        <Button size="sm" variant="ghost" data-testid="trim-preview" disabled={blocked || !length(edit.selection)} onClick={() => preview.play(edit.selection)}><Eye />{t("trim.playRange")}</Button>
        <Button size="sm" variant="outline" data-testid="trim-split" disabled={!cut({ ...edit, cursor }, "split")} onClick={() => apply("split")}><BetweenVerticalStart />{t("editor.split")}</Button>
        <Button size="sm" variant="outline" data-testid="trim-keep" disabled={!cut(edit, "keep")} onClick={() => apply("keep")}><Scissors />{t("editor.keep")}</Button>
        <Button size="sm" variant="outline" data-testid="trim-delete" disabled={!cut(edit, "delete")} onClick={() => apply("delete")} className="text-destructive hover:text-destructive"><Trash2 />{t("editor.delete")}</Button>
      </SelectionBar>
      {(recording || !project.exact || saveError) && <div className="space-y-1 px-4 pb-2.5 text-xs text-muted-foreground">
        {recording && <p>{t("editor.recording")}</p>}
        {!project.exact && mode !== "opening" && <p>{t(mode === "source" ? "trim.copyOnly" : "trim.stillOnly")}</p>}
        {saveError && <p role="alert" className="text-destructive">{t("editor.saveError")}</p>}
      </div>}
    </ToolPanel>
    {audio !== null && <SoundPanel sound={sound} edit={edit} frames={whole} commit={commit} change={change} stop={preview.stop} disabled={busy} original={original} setOriginal={setComparing} />}
    {audio !== null && <PausePanel playing={preview.playing} pauses={pauses} edit={edit} commit={commit} hear={hearPause} stop={preview.stop} silent={!preview.playable || look.volume === 0} recording={recording} disabled={busy} />}
    <Favorites edit={edit} commit={commit} add={collect} disabled={busy} play={!blocked}
      review={selection => { setCropping(false); change({ ...edit, selection, cursor: selection.start }); preview.play(selection); }}
      use={() => { setScope("favorites"); document.getElementById("media-export")?.scrollIntoView({ block: "center" }); }} />
    <ExportPanel markExtra={setExtra} review={blocked ? undefined : range => {
        setCropping(false); preview.review(range); stage.current?.scrollIntoView({ block: "center" });
      }} scope={scope} setScope={setScope} project={project} draft={draft} commit={commit} setAudio={value => { preview.stop(); pauses.close(); setAudio(value); }} busy={busy} setBusy={setBusy} stop={() => { preview.stop(); setCropping(false); }} captions={captions} relink={relink} />
  </>;
}
