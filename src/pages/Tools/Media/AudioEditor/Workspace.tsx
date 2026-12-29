import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BetweenVerticalStart, FileAudio, Flag, Headphones, Redo2, RotateCcw, Scissors, SkipBack, Trash2, Undo2, Volume2, VolumeX } from "lucide-react";
import type { Project, Track } from "@/audio-editor/contract";
import { CaptionPanel } from "../VideoTrimmer/CaptionPanel";
import { StemMixer } from "./StemMixer";
import { toggleSolo, type Solo } from "@/media-editing/export-plan";
import { cut, silent as isSilent, duration, formatTime, initialEdit, length, point, RATE, selectionLevel, setLevel, splitAt, treated, untreated, type Cut, type Edit } from "@/audio-editor/timeline";
import { activeCue, sourceAt } from "@/media-editing/timeline";
import { SPEEDS } from "@/media-editing/look";
import { isSteady, paceOf, savedLength, setPace } from "@/media-editing/pace";
import { cn } from "@/lib/utils";
import { showToast } from "@/utils/toast";
import { Button } from "@/components/ui/button";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { isShownLayer } from "@/lib/layers";
import { useCaptureActive } from "@/services/audio-recorder/controller";
import { ToolPanel } from "../../_shared/ui/ToolPanel";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";
import { isMacRecorder } from "../AudioRecorder/labels";
import { MediaSlider, ShortcutHints } from "../_shared/controls";
import { PlayIcon, SelectionBar } from "../_shared/SelectionBar";
import { ExportPanel } from "./ExportPanel";
import { PausePanel } from "./PausePanel";
import { SoundPanel } from "./SoundPanel";
import { usePauses } from "./usePauses";
import { useSound } from "./useSound";
import { usePlayback } from "./usePlayback";
import { Versions } from "./Versions";
import { Precision } from "./Precision";
import { Waveform } from "./Waveform";

/** The parts of an edit that are the work itself, not where the user is in it. */
const CONTENT = Object.keys(initialEdit(1)).filter(key => key !== "selection" && key !== "cursor") as (keyof Edit)[];
const same = (a: Edit, b: Edit) => a.stems === b.stems && a.softenCuts === b.softenCuts && a.selectionFade === b.selectionFade && a.protectedRanges === b.protectedRanges && CONTENT.every(key => a[key] === b[key]);
const FADES = [0, 0.2, 0.5, 1, 2, 3, 5, 10];

export function Workspace({ project, track, busy, setBusy, chooseTrack, relink }: {
  relink: () => void;
  project: Project; track: Track; busy: boolean; setBusy: (b: boolean) => void; chooseTrack: (edit: Edit, directory?: string, captions?: Project["captions"]) => void;
}) {
  const { t } = useTranslation("recorder");
  const recording = useCaptureActive();
  const [captions, setCaptions] = useState(project.captions);
  const [edit, setEdit] = useState(project.edit!);
  // Undo/redo recovers solo provenance within this project. It never leaks into a saved draft.
  const solos = useRef(new WeakMap<NonNullable<Edit["stems"]>, Solo>()).current;
  const solo = edit.stems && solos.get(edit.stems);
  function changeSolo(role: Solo["role"]) {
    if (!edit.stems) return;
    const next = toggleSolo(edit.stems, role, solo);
    if (next.solo) solos.set(next.stems, next.solo);
    commit({ ...edit, stems: next.stems });
  }
  const [directory, setDirectory] = useState(project.directory);
  const history = useRef<{ undo: Edit[]; redo: Edit[] }>({ undo: [], redo: [] });
  const [saveFailed, setSaveFailed] = useState(false);
  const draft = { id: project.id, track: track.index, edit };
  const total = duration(edit.parts);
  const silent = isSilent(edit);
  const combinedGain = edit.stems
    ? (edit.stems.input.muted ? 0 : edit.stems.input.gain) + (edit.stems.system.muted ? 0 : edit.stems.system.gain)
    : 100;
  const [loop, setLoop] = useState(false);
  const [fine, setFine] = useState(false);
  const [scrub, setScrub] = useState(false);
  const scrubbed = useRef(-Infinity);
  const [comparing, setComparing] = useState(false);
  const original = comparing && treated(edit);
  const playback = usePlayback(draft, track.channels, recording, original);
  const hasSelection = length(edit.selection) > 0;
  const cursor = playback.position ?? edit.cursor;
  const canDelete = !!cut(edit, "delete");
  const byMarks = useMemo(() => project.marks ? splitAt(edit, project.marks, project.markLabels) : null, [edit, project.marks, project.markLabels]);
  const canSplit = !!cut({ ...edit, cursor }, "split");
  const { undo, redo } = history.current;
  const [gain, setGain] = useState<number | null>(null);
  const [level, setLevelDrag] = useState<number | null>(null);
  const pauses = usePauses(draft, edit, busy || recording, undefined, captions, project.marks);
  const sound = useSound(draft, edit, commit, busy || recording);
  const blocked = silent || recording || sound.waiting;
  const chosenLevel = useMemo(() => selectionLevel(edit), [edit]);
  // While the slider moves, the waveform already shows it.
  const shown = useMemo(() => {
    const next = level === null ? edit : setLevel(edit, level) ?? edit;
    return original ? untreated(next) : next;
  }, [edit, level, original]);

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
    const moving = prev && same(prev, edit);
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
    } else if (!blocked) {
      if (loop && hasSelection) void playback.play("selection", edit, { repeat: true });
      else void playback.play("play");
    }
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
      else if (e.code === "KeyS") apply("split");
      else if (e.code === "KeyB" && treated(edit)) setComparing(!original);
      // The delete key of a Mac keyboard is Backspace.
      else if (e.key === "Delete" || e.key === "Backspace") apply("delete");
      // What is going on ends first; only then does Escape leave the page.
      else if (e.key === "Escape" && playback.playing) toggle();
      else if (e.key === "Escape" && hasSelection) setEdit({ ...edit, selection: point(cursor) });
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
  function finishLevel(value: number) {
    setLevelDrag(null);
    const next = value === chosenLevel ? null : setLevel(edit, value);
    if (next) commit(next);
  }
  function changePace(value: string) {
    const next = setPace(edit, edit.parts, edit.selection, value === "whole" ? null : +value);
    if (next) commit(next); else showToast(t("look.too_many_speeds"), "error");
  }
  const pristine = !edit.selectionFade && !edit.softenCuts && !edit.protectedRanges?.length && !edit.stems && edit.parts.length === 1 && total === track.frames && edit.gain === 100 && !edit.muted
    && !edit.fadeIn && !edit.fadeOut && !edit.levels.length && !edit.names.length && !treated(edit) && isSteady(edit);
  const pace = useMemo(() => paceOf(edit, edit.parts, edit.selection), [edit]);
  const labels = useMemo(() => edit.paces.map(({ start, end, speed }) => ({ start, end, text: speed / 100 + "×" })), [edit.paces]);
  const mod = isMacRecorder() ? "⌘" : "Ctrl";
  const source = sourceAt(edit.parts, cursor);
  const notices = [
    saveFailed && { id: "save", text: t("editor.saveError"), bad: true },
    recording && { id: "recording", text: t("editor.recording") },
    silent ? { id: "silent", text: t("editor.silent") } : !edit.leveling && combinedGain * edit.gain * Math.max(100, ...edit.levels.map(l => l.gain)) > 1000000 && { id: "clipping", text: t("editor.clipping") },
  ].filter(item => !!item);
  return <>
    <ToolPanel icon={FileAudio} title={<span title={project.name}>{project.name}</span>}
      badge={<span className="text-xs tabular-nums text-muted-foreground">{t("editor.original")} {formatTime(track.frames)}</span>}
      actions={<>
        <span className="mr-1 max-w-64 truncate text-xs text-muted-foreground" title={track.label}>{track.label} · {track.sampleRate / 1000} kHz · {track.channels} ch</span>
        <Versions draft={draft} locked={busy} stop={playback.stop} restore={version => {
          playback.stop(); pauses.close(); setComparing(false);
          undo.length = redo.length = 0;
          setEdit(version.edit); setCaptions(version.captions);
        }} />
        {project.tracks.length > 1 && <Button variant="outline" size="sm" disabled={busy} onClick={() => chooseTrack(edit, directory, captions)}>{t("editor.track")}</Button>}
        <StudioIconButton label={t("editor.undo")} data-testid="editor-undo" disabled={!undo.length} onClick={() => restore(undo, redo)}><Undo2 /></StudioIconButton>
        <StudioIconButton label={t("editor.redo")} data-testid="editor-redo" disabled={!redo.length} onClick={() => restore(redo, undo)}><Redo2 /></StudioIconButton>
        <StudioIconButton label={t("editor.reset")} data-testid="editor-reset" disabled={pristine}
          onClick={() => commit(initialEdit(track.frames, project.mix))}><RotateCcw /></StudioIconButton>
      </>}
      footer={<ShortcutHints items={[
        [["Space"], t("editor.key_play")], [["I", "O"], t("editor.key_mark")], [["S"], t("editor.split")], [[isMacRecorder() ? "⌫" : "Delete"], t("editor.delete")],
        [[mod, "Z"], t("editor.undo")], [[mod, t("editor.key_wheel")], t("editor.key_zoom")], ...(treated(edit) ? [[["B"], t("sound.compare")] as [string[], string]] : []),
      ]}>{t("editor.autosaved")}</ShortcutHints>}>
      <div className="px-4 pt-3 pb-1.5">
        <Waveform draft={{ ...draft, edit: shown }} curve={original ? undefined : sound.curve?.gains} marks={pauses.marks} flags={project.marks} flagLabels={project.markLabels} labels={labels}
          audition={!fine || !scrub || blocked || busy ? undefined : at => {
            if (performance.now() - scrubbed.current < 220) return;
            scrubbed.current = performance.now();
            void playback.play("selection", { ...edit, selection: { start: Math.max(0, at - 0.1 * RATE), end: Math.min(total, at + 0.14 * RATE) } }, { dryEdges: true });
          }} cursor={cursor} change={next => setEdit({ ...next, levels: edit.levels, denoise: edit.denoise, leveling: edit.leveling })} stop={playback.stop} paused={busy || recording} leading={<div className="flex items-center gap-1">
          <StudioIconButton label={t("editor.rewind")} onClick={() => { playback.stop(); setEdit({ ...edit, cursor: 0 }); }}><SkipBack /></StudioIconButton>
          <Button size="sm" className="min-w-[76px]" data-testid="editor-play" data-mode={playback.playing ?? "idle"} disabled={blocked} onClick={toggle}>
            <PlayIcon playing={!!playback.playing} />{playback.playing ? t("editor.pause") : t("editor.play")}
          </Button>
        </div>} />
      </div>
      <SelectionBar selection={edit.selection} mark={mark} clear={() => { playback.stop(); setEdit({ ...edit, selection: point(cursor) }); }}>
        <div className="flex max-w-full flex-wrap items-center justify-end gap-1.5">
          <Button variant="ghost" size="sm" data-testid="editor-preview" disabled={!hasSelection || blocked} onClick={() => void playback.play("selection", edit, { repeat: loop })}><Headphones />{t("editor.preview")}</Button>
          <Button size="sm" variant={loop ? "secondary" : "ghost"} aria-pressed={loop} disabled={!hasSelection || blocked} data-testid="editor-loop"
            onClick={() => { if (playback.playing === "selection") playback.stop(); setLoop(!loop); }}>{t("fine.loop")}</Button>
          <Button size="sm" variant="ghost" aria-expanded={fine} onClick={() => setFine(!fine)} data-testid="editor-fine">{t("fine.title")}</Button>
          <Button variant="ghost" size="sm" data-testid="editor-seam" disabled={!canDelete || blocked} onClick={() => void playback.play("seam")}>{t("editor.seam")}</Button>
        </div>
        <div className="flex max-w-full flex-wrap items-center justify-end gap-1.5">
          <Button variant="outline" size="sm" data-testid="editor-split" disabled={!canSplit} onClick={() => apply("split")}><BetweenVerticalStart />{t("editor.split")}</Button>
          {project.marks && <Button variant="outline" size="sm" data-testid="editor-split-marks" title={t("editor.split_marks_hint")} disabled={!byMarks} onClick={() => { if (byMarks) commit(byMarks); }}><Flag />{t("editor.split_marks")}</Button>}
          <Button variant="outline" size="sm" data-testid="editor-keep" disabled={!cut(edit, "keep")} onClick={() => apply("keep")}><Scissors />{t("editor.keep")}</Button>
          <Button variant="outline" size="sm" data-testid="editor-delete" disabled={!canDelete} className="text-destructive hover:text-destructive" onClick={() => apply("delete")}><Trash2 />{t("editor.delete")}</Button>
        </div>
      </SelectionBar>
      {fine && <Precision edit={edit} at={cursor} commit={commit} blocked={blocked} scrub={scrub} setScrub={setScrub}
        move={next => { playback.stop(); setEdit(next); }} />}
      {edit.stems && <StemMixer edit={edit} stop={playback.stop} soloRole={solo?.role} onSolo={changeSolo} commit={next => {
        if (solo && next.stems && next.stems.input.muted === edit.stems!.input.muted
          && next.stems.system.muted === edit.stems!.system.muted) solos.set(next.stems, solo);
        commit(next);
      }} />}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t px-4 py-2 text-xs">
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground">{t("editor.master")}</span>
          <StudioIconButton label={t("editor.mute")} aria-pressed={edit.muted} onClick={() => commit({ ...edit, muted: !edit.muted })}>{silent ? <VolumeX /> : <Volume2 />}</StudioIconButton>
          <MediaSlider data-testid="editor-gain" aria-label={t("editor.volume")} title={t("editor.reset_gain")} className="w-36" value={gain ?? edit.gain}
            onChange={e => { playback.stop(); setGain(+e.target.value); }} onPointerUp={e => finishGain(+e.currentTarget.value)} onKeyUp={e => finishGain(+e.currentTarget.value)} onDoubleClick={() => finishGain(100)}
            onBlur={e => { if (gain !== null) finishGain(+e.target.value); }} onPointerCancel={() => setGain(null)} />
          <span className="w-9 tabular-nums text-muted-foreground">{gain ?? edit.gain}%</span>
        </div>
        <div className={"flex items-center gap-2 transition-opacity duration-200 " + (hasSelection ? "" : "opacity-45")}>
          <span className="text-muted-foreground">{t("editor.selection_volume")}</span>
          <StudioIconButton label={t("editor.mute_selection")} data-testid="editor-level-mute" aria-pressed={hasSelection && chosenLevel === 0} disabled={!hasSelection}
            onClick={() => finishLevel(chosenLevel === 0 ? 100 : 0)}>{hasSelection && chosenLevel === 0 ? <VolumeX /> : <Volume2 />}</StudioIconButton>
          <MediaSlider data-testid="editor-level-gain" aria-label={t("editor.selection_volume")} title={t("editor.reset_gain")} className="w-36" disabled={!hasSelection} value={level ?? chosenLevel ?? 100}
            onChange={e => { playback.stop(); setLevelDrag(+e.target.value); }} onPointerUp={e => finishLevel(+e.currentTarget.value)} onKeyUp={e => finishLevel(+e.currentTarget.value)} onDoubleClick={() => finishLevel(100)}
            onBlur={e => { if (level !== null) finishLevel(+e.target.value); }} onPointerCancel={() => setLevelDrag(null)} />
          <span className="w-9 tabular-nums text-muted-foreground">{level === null && chosenLevel === null ? t("editor.mixed") : (level ?? chosenLevel) + "%"}</span>
        </div>
        <div className="flex items-center gap-4">
          {(["fadeIn", "fadeOut"] as const).map(side => <label key={side} className="flex items-center gap-2 text-muted-foreground">
            {side === "fadeIn" ? t("editor.fadeIn") : t("editor.fadeOut")}
            <Select value={String(edit[side] / RATE)} onValueChange={value => commit({ ...edit, [side]: Math.round(+value * RATE) })}>
              <SelectTrigger size="sm" data-testid={"editor-" + side} className="text-xs text-foreground"><SelectValue /></SelectTrigger>
              <SelectContent>{FADES.map(value => <SelectItem key={value} value={String(value)}>{value ? t("settings.seconds", { value }) : t("editor.fade_off")}</SelectItem>)}</SelectContent>
            </Select>
          </label>)}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className="flex items-center gap-2 text-muted-foreground">{t("look.speed")}
            <Select value={String(edit.speed)} onValueChange={value => commit({ ...edit, speed: +value })}>
              <SelectTrigger size="sm" data-testid="editor-speed" className="text-xs tabular-nums text-foreground"><SelectValue /></SelectTrigger>
              <SelectContent>{SPEEDS.map(value => <SelectItem key={value} value={String(value)}>{value / 100}×</SelectItem>)}</SelectContent>
            </Select>
          </label>
          <label className={cn("flex items-center gap-2 text-muted-foreground transition-opacity duration-200", !hasSelection && "opacity-45")}>{t("look.selection_speed")}
            <Select value={pace === undefined ? "" : String(pace ?? "whole")} disabled={!hasSelection} onValueChange={changePace}>
              <SelectTrigger size="sm" data-testid="editor-pace" className="text-xs tabular-nums text-foreground"><SelectValue placeholder="—" /></SelectTrigger>
              <SelectContent><SelectItem value="whole">{t("look.as_whole")}</SelectItem>{SPEEDS.map(value => <SelectItem key={value} value={String(value)}>{value / 100}×</SelectItem>)}</SelectContent>
            </Select>
          </label>
          {!isSteady(edit) && <span data-testid="editor-result" className="tabular-nums text-muted-foreground">{t("look.result")} <span className="font-mono text-foreground">{formatTime(savedLength(edit.parts, edit))}</span></span>}
        </div>
      </div>
      {track.clock && (track.clock.start !== 0 || track.clock.end !== track.frames) &&
        <p data-testid="editor-video-clock" className="px-4 pb-2.5 text-xs text-muted-foreground">{t("editor.videoClock")}</p>}
      {project.unlinked && <p role="status" className="px-4 pb-2.5 text-xs text-amber-700 dark:text-amber-400">{t("dual.unlinked")}</p>}
      {project.stemFrames && (["system", "input"] as const).map(role => {
        const missing = track.frames - project.stemFrames![role];
        return missing > 0 && <p key={role} role="status" data-testid={"stem-short-" + role} className="px-4 pb-2.5 text-xs text-amber-700 dark:text-amber-400">
          {t("dual.shortTrack", { source: t(role === "system" ? "input.system" : "input.source"), duration: formatTime(missing) })}
        </p>;
      })}
      {/^(mp3|aac|opus|vorbis|ac3|wmav)/.test(track.codec) && <p className="px-4 pb-2.5 text-xs text-muted-foreground">{t("editor.lossy")}</p>}
      <div role="status">
        <DialogTransition transitionKey={notices.map(item => item.id).join()} stageClassName="space-y-1 px-4 pb-2.5 text-xs">
          {notices.map(item => <p key={item.id} className={item.bad ? "text-destructive" : "text-amber-700 dark:text-amber-400"}>{item.text}</p>)}
        </DialogTransition>
      </div>
    </ToolPanel>
    <SoundPanel sound={sound} edit={edit} frames={track.frames} commit={commit} change={setEdit} stop={playback.stop} disabled={busy} original={original} setOriginal={setComparing} />
    <PausePanel playing={playback.playing === "seam"} pauses={pauses} edit={edit} commit={commit} silent={silent || sound.waiting} recording={recording} disabled={busy} stop={playback.stop} hear={(pause, ended) => {
      const next = { ...edit, selection: pause.remove, cursor: pause.remove.start };
      setEdit(next);
      void playback.play("seam", next, { ended });
    }} />
    <CaptionPanel track={track.index} saveDraft={() => window.audioEditor!.save(draft)} hear={blocked ? undefined : (range, ended) => { void playback.play("selection", { ...edit, selection: range }, { ended, dryEdges: true }); }}
      id={project.id} api={window.audioEditor!} captions={captions} setCaptions={setCaptions} cue={captions && activeCue(captions.cues, source)} playing={!!playback.playing}
      edit={edit} commit={commit} change={setEdit} stop={playback.stop} disabled={busy} tempo={edit} />
    <ExportPanel name={project.name} commit={commit} directory={directory} setDirectory={setDirectory} draft={draft} recording={recording} busy={busy} setBusy={setBusy} stop={playback.stop}
      relink={relink} stemFrames={project.stemFrames} restoreMix={solo ? () => changeSolo(solo.role) : undefined} />
  </>;
}
