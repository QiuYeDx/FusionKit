import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AudioLines, BetweenVerticalStart, FileAudio, Pause, Play, Redo2, RotateCcw, Scissors, SkipBack, Trash2, Undo2, Volume2, VolumeX } from "lucide-react";
import type { Project, Track } from "@/audio-editor/contract";
import { CaptionPanel } from "../VideoTrimmer/CaptionPanel";
import { StemMixer } from "./StemMixer";
import { cut, silent as isSilent, duration, formatTime, initialEdit, length, parseTime, point, type Cut, type Edit } from "@/audio-editor/timeline";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isShownLayer } from "@/lib/layers";
import { useRecorderState } from "@/services/audio-recorder/controller";
import { showToast } from "@/utils/toast";
import { ToolPanel } from "../../_shared/ui/ToolPanel";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";
import { ExportPanel } from "./ExportPanel";
import { usePlayback } from "./usePlayback";
import { Waveform } from "./Waveform";

export function TimeField({ label, frame, onChange, id }: { label: string; frame: number; onChange: (n: number) => void; id: string }) {
  const [value, setValue] = useState<string | null>(null);
  const { t } = useTranslation("recorder");
  return <label className="flex items-center gap-2 text-xs text-muted-foreground">{label}
    <Input data-testid={"editor-" + id} className="h-8 w-[116px] px-2 text-center font-mono text-xs text-foreground" value={value ?? formatTime(frame)}
      onChange={e => setValue(e.target.value)} onFocus={e => e.target.select()}
      onBlur={() => {
        if (value === null) return;
        const next = parseTime(value);
        if (next === null) showToast(t("editor.invalid"), "error");
        else onChange(next);
        setValue(null);
      }} onKeyDown={e => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") { e.stopPropagation(); setValue(null); }
      }} />
  </label>;
}

export function Workspace({ project, track, busy, setBusy, chooseTrack }: {
  project: Project; track: Track; busy: boolean; setBusy: (b: boolean) => void; chooseTrack: (edit: Edit, directory?: string, captions?: Project["captions"]) => void;
}) {
  const { t } = useTranslation("recorder");
  const recording = !!useRecorderState().snapshot?.activeId;
  const [captions, setCaptions] = useState(project.captions);
  const [edit, setEdit] = useState(project.edit!);
  const [directory, setDirectory] = useState(project.directory);
  const history = useRef<{ undo: Edit[]; redo: Edit[] }>({ undo: [], redo: [] });
  const [saveFailed, setSaveFailed] = useState(false);
  const draft = { id: project.id, track: track.index, edit };
  const total = duration(edit.parts);
  const selected = length(edit.selection);
  const silent = isSilent(edit);
  const combinedGain = edit.stems
    ? (edit.stems.input.muted ? 0 : edit.stems.input.gain) + (edit.stems.system.muted ? 0 : edit.stems.system.gain)
    : 100;
  const playback = usePlayback(draft, track.channels, recording);
  const hasSelection = selected > 0;
  const cursor = playback.position ?? edit.cursor;
  const canDelete = !!cut(edit, "delete");
  const canSplit = !!cut({ ...edit, cursor }, "split");
  const { undo, redo } = history.current;
  const [gain, setGain] = useState<number | null>(null);

  const previous = useRef<Edit | null>(null);
  useEffect(() => {
    let live = true;
    const save = () => {
      window.audioEditor!.save({ id: project.id, track: track.index, edit })
        .then(() => { if (live) setSaveFailed(false); }, () => { if (live) setSaveFailed(true); });
    };
    // Dragging a handle can move dozens of times a second. Structural edits save immediately.
    const prev = previous.current;
    previous.current = edit;
    const moving = prev && prev.stems === edit.stems && prev.parts === edit.parts && prev.gain === edit.gain && prev.muted === edit.muted
      && prev.fadeIn === edit.fadeIn && prev.fadeOut === edit.fadeOut;
    const timer = moving ? window.setTimeout(save, 100) : undefined;
    if (timer === undefined) save();
    return () => { live = false; clearTimeout(timer); };
  }, [edit, project.id, track.index]);
  const latest = useRef(draft);
  latest.current = draft;
  useEffect(() => () => { void window.audioEditor!.save(latest.current).catch(() => undefined); }, []);

  function commit(next: Edit) {
    playback.stop();
    undo.push(edit);
    if (undo.length > 100) undo.shift();
    redo.length = 0;
    setEdit(next);
  }
  function restore(stack: Edit[], reverse: Edit[]) {
    const next = stack.pop();
    if (!next) return;
    playback.stop();
    reverse.push(edit);
    setEdit(next);
  }
  function apply(action: Cut) {
    const next = cut({ ...edit, cursor }, action);
    if (next) commit(next);
  }
  function mark(side: "start" | "end", value: number) {
    playback.stop();
    const frame = Math.max(0, Math.min(total, value));
    const selection = side === "start" ? { start: frame, end: Math.max(frame, edit.selection.end) }
      : { start: Math.min(edit.selection.start, frame), end: frame };
    setEdit({ ...edit, cursor: frame, selection });
  }
  function toggle() {
    if (playback.playing) {
      playback.stop();
      setEdit({ ...edit, cursor });
    } else if (!silent && !recording) void playback.play("play");
  }

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.repeat || e.altKey ||
        (e.target instanceof Element && e.target.closest("input,select,textarea,[contenteditable=true],[role=combobox]")) ||
        Array.from(document.querySelectorAll('[role=dialog],[role=alertdialog],[role=menu],[role=listbox]')).some(isShownLayer)) return;
      if (e.ctrlKey || e.metaKey) {
        if (e.key.toLowerCase() !== "z") return;
        if (e.shiftKey) restore(redo, undo); else restore(undo, redo);
      } else if (e.code === "Space") toggle();
      else if (e.code === "KeyI") mark("start", cursor);
      else if (e.code === "KeyO") mark("end", cursor);
      else if (e.key === "Delete") apply("delete");
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  function finishGain(value: number) {
    setGain(null);
    if (edit.gain !== value) commit({ ...edit, gain: value });
  }
  return <>
    <ToolPanel icon={FileAudio} title={<span title={project.name}>{project.name}</span>}
      badge={<span className="text-xs tabular-nums text-muted-foreground">{t("editor.original")} {formatTime(track.frames)}</span>}
      actions={<>
        {project.tracks.length > 1 && <Button variant="ghost" size="sm" disabled={busy} onClick={() => chooseTrack(edit, directory, captions)}>{t("editor.track")}</Button>}
        <StudioIconButton label={t("editor.reset")} data-testid="editor-reset" disabled={!edit.stems && edit.parts.length === 1 && total === track.frames && edit.gain === 100 && !edit.muted && !edit.fadeIn && !edit.fadeOut}
          onClick={() => commit(initialEdit(track.frames, project.mix))}><RotateCcw /></StudioIconButton>
        <StudioIconButton label={t("editor.undo")} data-testid="editor-undo" disabled={!undo.length} onClick={() => restore(undo, redo)}><Undo2 /></StudioIconButton>
        <StudioIconButton label={t("editor.redo")} data-testid="editor-redo" disabled={!redo.length} onClick={() => restore(redo, undo)}><Redo2 /></StudioIconButton>
      </>}
      footer={<p className="py-1 text-[11px] text-muted-foreground">{t("editor.keys")}</p>}>
      <div className="flex flex-col gap-4 p-4 md:flex-row">
        <div className="flex flex-wrap items-center gap-3 md:w-40 md:flex-col md:items-stretch md:justify-center">
          <div className="min-w-0 max-w-full">
            <div className="flex items-center gap-1.5 text-xs font-medium"><AudioLines className="size-4 text-[var(--tool-media)]" /><span className="truncate" title={track.label}>{track.label}</span></div>
            <div className="mt-1 text-[11px] text-muted-foreground">{track.sampleRate / 1000} kHz · {track.channels} ch</div>
          </div>
          <div className="flex items-center gap-1">
            <StudioIconButton label={t("editor.mute")} aria-pressed={edit.muted} onClick={() => commit({ ...edit, muted: !edit.muted })}>{silent ? <VolumeX /> : <Volume2 />}</StudioIconButton>
            <input type="range" data-testid="editor-gain" aria-label={t("editor.volume")} className="h-4 w-20 accent-[var(--tool-media)]" min={0} max={200} value={gain ?? edit.gain}
              onChange={e => { playback.stop(); setGain(+e.target.value); }} onPointerUp={e => finishGain(+e.currentTarget.value)} onKeyUp={e => finishGain(+e.currentTarget.value)}
              onBlur={e => { if (gain !== null) finishGain(+e.target.value); }} onPointerCancel={() => setGain(null)} />
            <span className="text-xs tabular-nums">{gain ?? edit.gain}%</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {(["fadeIn", "fadeOut"] as const).map(side => <label key={side} className="flex items-center gap-1 text-xs">
              <input type="checkbox" className="accent-[var(--tool-media)]" data-testid={"editor-" + side} checked={edit[side]} onChange={() => commit({ ...edit, [side]: !edit[side] })} />
              {side === "fadeIn" ? t("editor.fadeIn") : t("editor.fadeOut")}
            </label>)}
          </div>
        </div>
        <Waveform draft={draft} cursor={cursor} change={setEdit} stop={playback.stop} paused={busy || recording} />
      </div>
      {track.clock && (track.clock.start !== 0 || track.clock.end !== track.frames) &&
        <p data-testid="editor-video-clock" className="px-4 py-2 text-xs text-muted-foreground">{t("editor.videoClock")}</p>}
      {project.unlinked && <p role="status" className="px-4 py-2 text-xs text-amber-700 dark:text-amber-400">{t("dual.unlinked")}</p>}
      {project.stemFrames && (["system", "input"] as const).map(role => {
        const missing = track.frames - project.stemFrames![role];
        return missing > 0 && <p key={role} role="status" data-testid={"stem-short-" + role} className="px-4 py-2 text-xs text-amber-700 dark:text-amber-400">
          {t("dual.shortTrack", { source: t(role === "system" ? "input.system" : "input.source"), duration: formatTime(missing) })}
        </p>;
      })}
      {edit.stems && <StemMixer edit={edit} commit={commit} stop={playback.stop} />}
      <div className="flex flex-wrap items-center gap-3 border-t px-4 py-3">
        <TimeField id="start" label={t("editor.start")} frame={edit.selection.start} onChange={n => mark("start", n)} />
        <TimeField id="end" label={t("editor.end")} frame={edit.selection.end} onChange={n => mark("end", n)} />
        <span className="text-xs tabular-nums text-muted-foreground">{t("editor.selected")} {formatTime(selected)}</span>
        <Button variant="ghost" size="sm" disabled={!hasSelection} onClick={() => setEdit({ ...edit, selection: point(cursor) })}>{t("editor.clear")}</Button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 px-4 pb-4">
        <StudioIconButton label={t("editor.rewind")} onClick={() => { playback.stop(); setEdit({ ...edit, cursor: 0 }); }}><SkipBack /></StudioIconButton>
        <Button size="sm" data-testid="editor-play" data-mode={playback.playing ?? "idle"} disabled={silent || recording} onClick={toggle}>
          {playback.playing ? <><Pause />{t("editor.pause")}</> : <><Play />{t("editor.play")}</>}
        </Button>
        <Button variant="outline" size="sm" data-testid="editor-preview" disabled={!selected || silent || recording} onClick={() => void playback.play("selection")}>{t("editor.preview")}</Button>
        <Button variant="outline" size="sm" data-testid="editor-seam" disabled={!canDelete || silent || recording} onClick={() => void playback.play("seam")}>{t("editor.seam")}</Button>
        <div className="flex flex-wrap items-center gap-1.5 md:ml-auto">
          <Button variant="outline" size="sm" data-testid="editor-split" disabled={!canSplit} onClick={() => apply("split")}><BetweenVerticalStart />{t("editor.split")}</Button>
          <Button variant="outline" size="sm" data-testid="editor-keep" disabled={!cut(edit, "keep")} onClick={() => apply("keep")}><Scissors />{t("editor.keep")}</Button>
          <Button variant="outline" size="sm" data-testid="editor-delete" disabled={!canDelete} className="text-destructive" onClick={() => apply("delete")}><Trash2 />{t("editor.delete")}</Button>
        </div>
      </div>
      <div className="space-y-1 px-4 text-xs text-muted-foreground [&>p]:pb-3" role="status">
        {saveFailed && <p className="text-destructive">{t("editor.saveError")}</p>}
        {recording && <p>{t("editor.recording")}</p>}
        {silent ? <p>{t("editor.silent")}</p> : combinedGain * edit.gain > 10000 && <p>{t("editor.clipping")}</p>}
        {/^(mp3|aac|opus|vorbis|ac3|wmav)/.test(track.codec) && <p>{t("editor.lossy")}</p>}
      </div>
    </ToolPanel>
    <CaptionPanel id={project.id} api={window.audioEditor!} captions={captions} setCaptions={setCaptions}
      edit={edit} commit={commit} change={setEdit} stop={playback.stop} disabled={busy} />
    <ExportPanel directory={directory} setDirectory={setDirectory} draft={draft} recording={recording} busy={busy} setBusy={setBusy} stop={playback.stop} />
  </>;
}
