import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BetweenVerticalStart, ChevronLeft, ChevronRight, Eye, Film as FilmIcon, FolderOpen, LoaderCircle, Redo2, RotateCcw, Scissors, Trash2, Undo2 } from "lucide-react";
import { cut, duration, formatTime, initialEdit, length, point, type Cut, type Edit } from "@/audio-editor/timeline";
import type { VideoProject } from "@/media-editing/contract";
import { activeCue, snap, sourceAt } from "@/media-editing/timeline";
import { Button } from "@/components/ui/button";
import { isShownLayer } from "@/lib/layers";
import { showToast } from "@/utils/toast";
import { useRecorderState } from "@/services/audio-recorder/controller";
import { TOOL_META } from "../../_shared/toolMeta";
import ToolPageHeader from "../../_shared/ToolPageHeader";
import { ToolDetailLayout } from "../../_shared/ui/ToolDetailLayout";
import { useToolFileDropTarget } from "../../_shared/ui/ToolFileDropScope";
import { ToolFilePickerSurface } from "../../_shared/ui/ToolFilePickerSurface";
import { ToolPanel } from "../../_shared/ui/ToolPanel";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";
import { isMacRecorder } from "../AudioRecorder/labels";
import { Arrive, ShortcutHints } from "../_shared/controls";
import { PlayIcon, SelectionBar } from "../_shared/SelectionBar";
import { UnsupportedTool } from "../_shared/UnsupportedTool";
import { Waveform, type FilmProps } from "../AudioEditor/Waveform";
import { CaptionPanel } from "./CaptionPanel";
import { ExportPanel } from "./ExportPanel";
import { Film, usePreview } from "./Preview";

export default function VideoTrimmer() {
  const { t } = useTranslation("recorder");
  const api = typeof window !== "undefined" ? window.videoTrimmer : undefined;
  const [project, setProject] = useState<VideoProject | null>(null);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(!!api?.supported);
  useEffect(() => {
    if (!api?.supported) return;
    let live = true;
    void api.resume().then(p => {
      if (!live) return;
      if (p === "missing") setMissing(true);
      else setProject(p);
    }).catch(() => { if (live) setMissing(true); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [api]);

  async function open(file?: File, relink = false) {
    if (!api || busy || loading) return;
    setLoading(true);
    try {
      const value = file ? await api.drop(file) : await api.pick(relink);
      if (value) { setProject(value); setMissing(false); }
    } catch { showToast(relink ? t("editor.wrong") : t("trim.openError"), "error"); }
    finally { setLoading(false); }
  }
  const { dropProps, dragging } = useToolFileDropTarget({
    pageWide: true, label: t("trim.drop"), disabled: !api?.supported || busy || loading,
    onDrop: e => {
      if (e.dataTransfer.files.length !== 1) { showToast(t("editor.single"), "error"); return; }
      void open(e.dataTransfer.files[0]);
    },
  });
  const header = <ToolPageHeader meta={TOOL_META.videoTrimmer} title={t("trim.title")} description={t("trim.description")}
    right={project ? <Button size="sm" variant="outline" data-testid="trim-open" disabled={busy || loading} onClick={() => void open()}>
      {loading ? <LoaderCircle className="animate-spin" /> : <FolderOpen />}{t("editor.open")}
    </Button> : null} />;
  return <div data-testid="video-trimmer" {...dropProps}>
    <ToolDetailLayout header={header} aside={null} asideClassName="hidden" className="lg:[&>div.grid]:grid-cols-1">
      {!api?.supported ? <UnsupportedTool /> : !project ? <>
        {missing && <div className="flex items-center gap-3 text-sm" role="alert">
          {t("editor.missing")}<Button variant="outline" size="sm" disabled={loading} onClick={() => void open(undefined, true)}>{t("editor.relink")}</Button>
        </div>}
        <ToolFilePickerSurface layout="stacked" className="py-14" data-testid="trim-picker" title={t("trim.drop")}
          description={t("trim.types")} icon={<FilmIcon />} actionLabel={loading ? t("trim.indexing") : t("editor.open")}
          disabled={loading} dragging={dragging} onSelect={() => void open()} />
      </> : <Arrive key={project.id}><Workspace project={project} busy={busy} setBusy={setBusy} /></Arrive>}
    </ToolDetailLayout>
  </div>;
}

function Workspace({ project, busy, setBusy }: { project: VideoProject; busy: boolean; setBusy: (v: boolean) => void }) {
  const { t } = useTranslation("recorder");
  const api = window.videoTrimmer!;
  const [edit, setEdit] = useState(project.edit);
  const [audio, setAudio] = useState(project.audio);
  const [captions, setCaptions] = useState(project.captions);
  const [saveError, setSaveError] = useState(false);
  const { id, frames } = project;
  const original = frames[frames.length - 1];
  const total = duration(edit.parts);
  const draft = { id, edit, audio };
  // Only what the timeline draws: its pictures must not redraw for anything else.
  const waveDraft = { id, track: project.audio ?? 0, edit };
  const recording = !!useRecorderState().snapshot?.activeId;
  const preview = usePreview(project, draft, recording);
  const { undo, redo } = useRef({ undo: [] as Edit[], redo: [] as Edit[] }).current;
  const latest = useRef(draft);
  latest.current = draft;
  const prevParts = useRef(edit.parts);
  useEffect(() => {
    const save = () => void api.save({ id, edit, audio }).then(() => setSaveError(false), () => setSaveError(true));
    if (edit.parts !== prevParts.current) { prevParts.current = edit.parts; save(); return; }
    const timer = setTimeout(save, 80);
    return () => clearTimeout(timer);
  }, [api, id, edit, audio]);
  useEffect(() => () => { void api.save(latest.current).catch(() => undefined); }, [api]);

  const align = (at: number, step = 0) => snap(edit.parts, frames, at, step);
  const cursor = align(preview.cursor);
  function change(next: Edit) {
    const { selection } = next;
    setEdit({ ...next, cursor: align(next.cursor), selection: { start: align(selection.start), end: align(selection.end) } });
  }
  function commit(next: Edit) {
    if (next.parts.length > 32) { showToast(t("trim.noPlan"), "error"); return; }
    preview.stop();
    undo.push(edit);
    if (undo.length > 100) undo.shift();
    redo.length = 0;
    setEdit(next);
  }
  function restore(from: Edit[], to: Edit[]) {
    const prev = from.pop();
    if (prev) { preview.stop(); to.push(edit); setEdit(prev); }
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
    else if (!busy) void preview.play();
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.repeat || e.altKey ||
        (e.target instanceof Element && e.target.closest("input,select,textarea,[contenteditable=true],[role=combobox]")) ||
        Array.from(document.querySelectorAll('[role=dialog],[role=alertdialog],[role=menu],[role=listbox]')).some(isShownLayer)) return;
      if (e.ctrlKey || e.metaKey) {
        if (e.code !== "KeyZ") return;
        if (e.shiftKey) restore(redo, undo); else restore(undo, redo);
      } else if (e.code === "Space") toggle();
      else if (e.code === "KeyI") mark("start", cursor);
      else if (e.code === "KeyO") mark("end", cursor);
      else if (e.code === "KeyS") apply("split");
      // The delete key of a Mac keyboard is Backspace.
      else if (e.key === "Delete" || e.key === "Backspace") apply("delete");
      else if (e.key === "ArrowLeft" || e.key === "ArrowRight") step(e.key === "ArrowLeft" ? -1 : 1);
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const source = sourceAt(edit.parts, cursor);
  const currentCue = captions && cursor < total ? activeCue(captions.cues, source) : undefined;
  const mod = isMacRecorder() ? "⌘" : "Ctrl";
  const blocked = !project.exact || recording || busy;
  const film = useCallback((props: FilmProps) => <Film project={project} parts={edit.parts} {...props} />, [project, edit.parts]);
  return <>
    <ToolPanel icon={FilmIcon} title={<span title={project.name}>{project.name}</span>} badge={<span className="text-xs tabular-nums text-muted-foreground">{t("editor.original")} {formatTime(original)}</span>}
      actions={<>
        <span className="mr-1 text-xs text-muted-foreground">{project.width} × {project.height} · {project.codec.toUpperCase()} · {project.vfr ? "VFR" : Number(project.fps.toFixed(2)) + " fps"}</span>
        <StudioIconButton data-testid="trim-undo" label={t("editor.undo")} disabled={!undo.length} onClick={() => restore(undo, redo)}><Undo2 /></StudioIconButton>
        <StudioIconButton data-testid="trim-redo" label={t("editor.redo")} disabled={!redo.length} onClick={() => restore(redo, undo)}><Redo2 /></StudioIconButton>
        <StudioIconButton label={t("trim.reset")} disabled={edit.parts.length === 1 && total === original} onClick={() => commit(initialEdit(original))}><RotateCcw /></StudioIconButton>
      </>}
      footer={<ShortcutHints items={[
        [["Space"], t("editor.key_play")], [["←", "→"], t("trim.key_frame")], [["I", "O"], t("editor.key_mark")], [["S"], t("editor.split")],
        [[isMacRecorder() ? "⌫" : "Delete"], t("editor.delete")], [[mod, "Z"], t("editor.undo")], [[mod, t("editor.key_wheel")], t("editor.key_zoom")],
      ]}>{t("editor.autosaved")}</ShortcutHints>}>
      <div className="grid gap-3 p-3 md:grid-cols-2">
        <div className="relative min-w-0 self-center">
          {preview.media(toggle, blocked)}
          {currentCue && <div className="pointer-events-none absolute inset-x-3 bottom-9 line-clamp-3 text-center text-sm text-white"><span className="rounded-sm bg-black/75 box-decoration-clone px-1.5 py-0.5">{currentCue.text}</span></div>}
        </div>
        <div className="relative min-w-0 md:min-h-[300px]">
          <CaptionPanel side id={id} api={api} captions={captions} setCaptions={setCaptions} streams={project.subtitles} now={source} playing={preview.playing}
            edit={edit} commit={commit} change={change} frames={frames} disabled={busy} stop={preview.stop} />
        </div>
      </div>
      <div className="border-t px-4 pt-3 pb-1.5">
        <Waveform draft={waveDraft} change={change} cursor={cursor} paused={busy} stop={preview.stop} film={film} stepFrame={align}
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
        <Button size="sm" variant="ghost" data-testid="trim-preview" disabled={blocked || !length(edit.selection)} onClick={() => void preview.play(edit.selection)}><Eye />{t("trim.playRange")}</Button>
        <Button size="sm" variant="outline" data-testid="trim-split" disabled={!cut({ ...edit, cursor }, "split")} onClick={() => apply("split")}><BetweenVerticalStart />{t("editor.split")}</Button>
        <Button size="sm" variant="outline" data-testid="trim-keep" disabled={!cut(edit, "keep")} onClick={() => apply("keep")}><Scissors />{t("editor.keep")}</Button>
        <Button size="sm" variant="outline" data-testid="trim-delete" disabled={!cut(edit, "delete")} onClick={() => apply("delete")} className="text-destructive hover:text-destructive"><Trash2 />{t("editor.delete")}</Button>
      </SelectionBar>
      {(recording || !project.exact || saveError) && <div className="space-y-1 px-4 pb-2.5 text-xs text-muted-foreground">
        {recording && <p>{t("editor.recording")}</p>}
        {!project.exact && <p>{t("trim.stillOnly")}</p>}
        {saveError && <p role="alert" className="text-destructive">{t("editor.saveError")}</p>}
      </div>}
    </ToolPanel>
    <ExportPanel project={project} draft={draft} setAudio={value => { preview.stop(); setAudio(value); }} busy={busy} setBusy={setBusy} stop={preview.stop} captions={captions} />
  </>;
}
