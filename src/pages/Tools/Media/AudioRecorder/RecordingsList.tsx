import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { Scissors, Captions, ChevronDown, CircleAlert, Ellipsis, Eraser, Pencil, ChevronUp, FileAudio, FolderOpen, History, LoaderCircle, Play, RefreshCw, RotateCcw, Shuffle, Trash2, X } from "lucide-react";
import ConfirmDialog from "@/components/ConfirmDialog";
import { RECORDER_LIMITS, RECORDING_NAME_MAX, type Role, type RecorderSnapshot, type RecordingItem } from "@/audio-recorder/contract";
import { Button } from "@/components/ui/button";
import { AUDIO_EDITOR_ROUTE, MEDIA_CONVERTER_ROUTE } from "@/constants/router";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { recorderErrorCodeOf, type RecorderController } from "@/services/audio-recorder/controller";
import { useTranscribe } from "../_shared/useTranscribe";
import { showToast, toast } from "@/utils/toast";
import { isMediaConverterSupported } from "../../_shared/toolMeta";
import { ToolPanel } from "../../_shared/ui/ToolPanel";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";
import { DialogMotionRegion, DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { RecordingPlayer } from "./RecordingPlayer";
import { formatClock } from "./clock";
import { TaskRow } from "../_shared/controls";
import { StudioTaskQueue } from "../../Subtitle/SubtitleStudio/StudioTaskQueue";
import { formatBytes, formatDurationMs } from "../MediaConverter/format";
import { AUTO_STOP_LABELS, captureSummary, ERROR_LABELS, isMacRecorder, savedFormatSummary, STATUS_LABELS, warningLabel } from "./labels";

/**
 * Earlier recordings, newest first, in the queue-row layout of the other tools: the name, what
 * happened to it, and the actions its state allows. A recording the last run did not finish keeps
 * its audio and offers to recover it.
 */
export function RecordingsList({ snapshot, controller, language }: { snapshot: RecorderSnapshot | null; controller: RecorderController; language: string }) {
  const { t } = useTranslation("recorder");
  const navigate = useNavigate();
  const mac = isMacRecorder();
  const [removing, setRemoving] = useState<RecordingItem | null>(null);
  const [recovering, setRecovering] = useState<RecordingItem | null>(null);
  const [keepTracks, setKeepTracks] = useState(false);
  const [trashing, setTrashing] = useState<RecordingItem | null>(null);
  const [trashTracks, setTrashTracks] = useState<Role[]>([]);
  const [clearing, setClearing] = useState(false);
  /** One at a time is heard. */
  const [heard, setHeard] = useState<{ id: string; url: string; seek?: { at: number } } | null>(null);
  const [speed, setSpeed] = useState(1);
  const recording = !!snapshot?.activeId || !!snapshot?.testingInput;
  const items = snapshot?.recordings ?? [];
  const finished = items.filter(item => item.status === "done" && !item.cleanupPending).length;

  const perform = (work: () => Promise<void>, success?: string) => {
    work().then(() => { if (success) showToast(success, "success"); }, error => showToast(t(ERROR_LABELS[recorderErrorCodeOf(error)]), "error"));
  };

  const convert = async (item: RecordingItem) => {
    try {
      const { itemId, duplicate } = await controller.openInConverter(item.id);
      const notify = duplicate ? toast.info : toast.success;
      notify(t(duplicate ? "toast.already_in_converter" : "toast.added_to_converter"), {
        id: `recording-convert-${itemId}`, description: item.fileName, duration: 8000,
        action: {
          label: t(duplicate ? "toast.locate_conversion" : "toast.open_converter"),
          onClick: () => navigate(MEDIA_CONVERTER_ROUTE, { state: { recordingItemId: itemId } }),
        },
      });
    } catch (error) { showToast(t(ERROR_LABELS[recorderErrorCodeOf(error)]), "error"); }
  };

  /** Adds the file to Subtitle Studio's transcription drafts and shows them there; the user starts the transcription. */
  const addToStudio = useTranscribe();
  const transcribe = async (item: RecordingItem, role?: Role) => {
    try {
      await addToStudio(await controller.transcriptionSource(item.id, role));
    } catch (error) { showToast(t(ERROR_LABELS[recorderErrorCodeOf(error)]), "error"); }
  };

  const clearFinished = async () => {
    if (clearing) return;
    setClearing(true);
    try { showToast(t("toast.cleared", { count: await controller.clearFinished() }), "success"); }
    catch (error) { showToast(t(ERROR_LABELS[recorderErrorCodeOf(error)]), "error"); }
    finally { setClearing(false); }
  };

  return (
    <ToolPanel
      icon={History}
      title={t("list.title")}
      badge={items.length ? <span className="text-xs font-normal text-muted-foreground tabular-nums">{items.length}</span> : undefined}
      actions={items.length ? (
        <Button type="button" variant="ghost" size="sm" data-testid="recorder-clear" title={t("list.clear_description")} disabled={finished === 0 || clearing} onClick={() => void clearFinished()}>
          {clearing ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <Eraser />}{t("list.clear")}
        </Button>
      ) : undefined}
      footer={items.length ? <p data-testid="recorder-retention" className="py-1 text-[11px] leading-relaxed text-muted-foreground">{t("list.retention", { count: RECORDER_LIMITS.historyItems })}</p> : undefined}
    >
      <DialogTransition transitionKey="empty">{items.length === 0 ? (
        <p data-testid="recorder-empty" className="px-3 py-8 text-center text-xs leading-5 text-muted-foreground">{t("list.empty")}</p>
      ) : null}</DialogTransition>
      <StudioTaskQueue data-testid="recorder-list" aria-label={t("list.title")} className={items.length ? "" : "hidden"}>
        <AnimatePresence initial={false}>
          {items.map(item => (
            <RecordingRow
              key={item.id}
              item={item}
              language={language}
              onEdit={() => perform(async () => {
                await window.audioEditor!.recording(item.id, item.marks, item.markLabels);
                navigate(AUDIO_EDITOR_ROUTE);
              })}
              player={heard?.id === item.id ? <RecordingPlayer url={heard.url} seek={heard.seek} item={item} controller={controller} seconds={item.durationMs / 1000} marks={(item.marks ?? []).map(at => at / 1000)} blocked={recording} speed={speed} setSpeed={setSpeed}
                failed={t("item.play_failed")} onOutside={() => perform(() => controller.open(item.id))} /> : null}
              quiet={recording}
              onPlay={() => { if (heard?.id === item.id) setHeard(null); else perform(async () => setHeard({ id: item.id, ...await controller.listen(item.id) })); }}
              onRename={async name => {
                // The page must let go of the file first: Windows does not rename one that is being read.
                setHeard(previous => previous?.id === item.id ? null : previous);
                try { await controller.rename(item.id, name); return true; }
                catch (error) { showToast(t(ERROR_LABELS[recorderErrorCodeOf(error)]), "error"); return false; }
              }}
              onTranscribe={role => void transcribe(item, role)}
              onGap={at => {
                const seek = { at: Math.max(0, at - 2) };
                if (heard?.id === item.id) setHeard({ ...heard, seek });
                else perform(async () => setHeard({ id: item.id, seek, ...await controller.listen(item.id) }));
              }}
              onReveal={() => perform(() => controller.reveal(item.id))}
              onTrack={role => perform(() => controller.reveal(item.id, role))}
              onTrash={() => { setTrashTracks([]); setTrashing(item); }}
              onConvert={() => void convert(item)}
              onRecover={() => {
                if (item.needsMixChoice) { setKeepTracks(false); setRecovering(item); }
                else perform(() => controller.recover(item.id));
              }}
              onRemove={() => (item.status === "done" || item.status === "encoding" ? perform(() => controller.remove(item.id)) : setRemoving(item))}
            />
          ))}
        </AnimatePresence>
      </StudioTaskQueue>
      <ConfirmDialog
        variant="default"
        open={recovering !== null}
        onOpenChange={open => { if (!open) setRecovering(null); }}
        title={t("item.recover")}
        description={<>
          {t("item.mix_choice")}
          <label className="mt-3 flex items-center gap-2">
            <Checkbox data-testid="recover-keep-tracks" checked={keepTracks} onCheckedChange={value => setKeepTracks(value === true)} />
            {t("item.recover_tracks")}
          </label>
        </>}
        confirmText={t("item.recover")}
        onConfirm={() => { if (recovering) perform(() => controller.recover(recovering.id, keepTracks)); }}
      />
      <ConfirmDialog
        open={trashing !== null}
        onOpenChange={open => { if (!open) setTrashing(null); }}
        title={mac ? t("item.trash_title_mac") : t("item.trash_title")}
        description={trashing ? <>
          {trashing.fileName} — {mac ? t("item.trash_description_mac") : t("item.trash_description")}
          {trashing.tracks?.length ? <span className="mt-3 block">{t("dual.trash")}</span> : null}
          {trashing.tracks?.map(role => <label className="mt-2 flex items-center gap-2" key={role}>
            <Checkbox data-testid={"trash-" + role} checked={trashTracks.includes(role)}
              onCheckedChange={value => setTrashTracks(value === true ? [...trashTracks, role] : trashTracks.filter(r => r !== role))} />
            {role === "system" ? t("input.system") : t("input.source")} · {role}.wav
          </label>)}
        </> : ""}
        confirmText={mac ? t("item.trash_mac") : t("item.trash_confirm")}
        onConfirm={() => { if (trashing) perform(() => controller.trashRecording(trashing.id, trashTracks), mac ? t("toast.trashed_mac", { name: trashing.fileName }) : t("toast.trashed", { name: trashing.fileName })); }}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={open => { if (!open) setRemoving(null); }}
        title={t("item.remove_unfinished")}
        description={removing?.fileName ?? ""}
        confirmText={t("item.remove_unfinished")}
        onConfirm={() => { if (removing) perform(() => controller.remove(removing.id)); }}
      />
    </ToolPanel>
  );
}

function RecordingRow({ item, language, player, quiet, onGap, onRename, onTrack, onEdit, onPlay, onTranscribe, onReveal, onTrash, onConvert, onRecover, onRemove }: {
  item: RecordingItem; language: string; player: ReactNode; quiet: boolean; onRename: (name: string) => Promise<boolean>; onTrack: (role: Role) => void; onEdit: () => void; onPlay: () => void; onGap: (seconds: number) => void; onTranscribe: (role?: Role) => void; onReveal: () => void; onTrash: () => void; onConvert: () => void; onRecover: () => void; onRemove: () => void;
}) {
  const { t } = useTranslation("recorder");
  const statusIcon = item.status === "encoding" ? <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
    : item.status === "done" && item.fileAvailable ? <FileAudio aria-hidden className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
    : item.status === "done" ? <CircleAlert aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
    : item.status === "interrupted" ? <RotateCcw aria-hidden className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
    : <CircleAlert aria-hidden className="size-3.5 shrink-0 text-destructive" />;
  const duration = formatDurationMs(item.durationMs, language);
  const format = savedFormatSummary(t, item.format, item.bitrateKbps);
  const meta = item.sizeBytes === null
    ? t("item.meta_no_size", { duration, format })
    : t("item.meta", { duration, size: formatBytes(item.sizeBytes, language), format });
  const warning = warningLabel(item.warning);
  const note = item.status === "failed" && item.failure ? t(ERROR_LABELS[item.failure])
    : item.status === "interrupted" ? t("item.recover_hint")
    : item.cleanupPending ? t("item.cleanup_pending")
    : item.status === "done" && !item.fileAvailable ? t("item.file_missing")
    : item.mix && item.warning === "source_ended" && item.gaps?.length ? null
    : warning ? t(warning) : item.autoStop ? t(AUTO_STOP_LABELS[item.autoStop]) : null;
  const unfinished = item.status === "failed" || item.status === "interrupted";
  const present = useIsPresent();
  const [naming, setNaming] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  async function rename() {
    if (naming === null || saving || !naming.trim()) return;
    setSaving(true);
    if (await onRename(naming)) setNaming(null);
    setSaving(false);
  }
  // A recording that is saved while the page is open is pointed out once, where it landed.
  const before = useRef(item.status);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    if (item.status === "done" && before.current === "encoding") setFresh(true);
    before.current = item.status;
  }, [item.status]);

  const actions = <>
    {item.status === "done" && item.fileAvailable ? <>
      <StudioIconButton data-testid="recorder-item-play" label={player ? t("item.close_player") : t("item.play")} aria-expanded={!!player} disabled={quiet && !player} onClick={onPlay}>{player ? <ChevronUp /> : <Play />}</StudioIconButton>
      {typeof window !== "undefined" && window.audioEditor?.supported && <StudioIconButton data-testid="recorder-item-edit" label={t("editor.title")} onClick={onEdit}><Scissors /></StudioIconButton>}
      {item.mix?.keepTracks ? <DropdownMenu>
        <DropdownMenuTrigger asChild><Button type="button" size="icon-sm" variant="ghost" data-testid="recorder-item-transcribe" aria-label={t("item.transcribe")} title={t("item.transcribe")}><Captions /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => onTranscribe()}>{t("monitor.mix")}</DropdownMenuItem>
          {(["system", "input"] as const).map(role => <DropdownMenuItem key={role} disabled={!item.tracks?.includes(role)}
            data-testid={"recorder-transcribe-" + role} onSelect={() => onTranscribe(role)}>
            {t(role === "system" ? "input.system" : "input.source")}{!item.tracks?.includes(role) && " · " + t("monitor.unavailable")}
          </DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu> : <StudioIconButton data-testid="recorder-item-transcribe" label={t("item.transcribe")} onClick={() => onTranscribe()}><Captions /></StudioIconButton>}
      <StudioIconButton data-testid="recorder-item-reveal" label={t("item.reveal")} onClick={onReveal}><FolderOpen /></StudioIconButton>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon-sm" data-testid="recorder-item-more" aria-label={t("item.more")} title={t("item.more")}><Ellipsis /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onCloseAutoFocus={event => { if (nameField.current) { event.preventDefault(); nameField.current.focus(); } }}>
          <DropdownMenuItem disabled={!item.canRename} data-testid="recorder-item-rename" onSelect={() => setNaming(item.fileName.replace(/\.[^.]+$/, ""))}><Pencil />{t("item.rename")}</DropdownMenuItem>
          {isMediaConverterSupported() ? <DropdownMenuItem data-testid="recorder-item-convert" onSelect={onConvert}><Shuffle />{t("item.convert")}</DropdownMenuItem> : null}
          <DropdownMenuItem disabled={item.cleanupPending} data-testid="recorder-item-remove" onSelect={onRemove}><X />{t("item.remove")}</DropdownMenuItem>
          <DropdownMenuItem disabled={!item.canTrash} data-testid="recorder-item-trash" variant="destructive" onSelect={onTrash}><Trash2 />{isMacRecorder() ? t("item.trash_mac") : t("item.trash")}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </> : null}
    {unfinished && item.failure !== "empty_recording" ? <StudioIconButton data-testid="recorder-item-recover" label={t("item.recover")} onClick={onRecover}><RefreshCw /></StudioIconButton> : null}
    {!item.cleanupPending && item.status !== "encoding" && !(item.status === "done" && item.fileAvailable) ? (
      <StudioIconButton data-testid="recorder-item-remove" label={unfinished ? t("item.remove_unfinished") : t("item.remove")} onClick={onRemove}><X /></StudioIconButton>
    ) : null}
  </>;

  return (
    <TaskRow
      data-testid={present ? "recorder-item" : undefined}
      className="relative"
      data-status={item.status}
      name={item.fileName}
      icon={statusIcon}
      actions={actions}
      metadata={<>
        {fresh && <motion.span aria-hidden className="pointer-events-none absolute inset-0 rounded-[8px] bg-[color-mix(in_oklab,var(--tool-media)_13%,transparent)]"
          initial={{ opacity: 0 }} animate={{ opacity: [0, 1, 1, 0] }} transition={{ duration: 1.6, times: [0, 0.15, 0.45, 1], ease: "easeOut" }} onAnimationComplete={() => setFresh(false)} />}
        <span>{t(STATUS_LABELS[item.status])}</span>
        <span aria-hidden>·</span>
        <span>{meta}</span>
        {item.marks?.length ? <><span aria-hidden>·</span><span data-testid="recorder-item-marks">{t("item.marks", { count: item.marks.length })}</span></> : null}
        <span aria-hidden>·</span>
        <span data-testid="recorder-item-spec" className="tabular-nums">{captureSummary(t, item.capture)}</span>
      </>}
    >
      <DialogTransition transitionKey={naming === null ? "" : "name"}>{naming === null ? null : <form className="mt-1.5 ml-[23px] flex items-center gap-1.5" onSubmit={event => { event.preventDefault(); void rename(); }}>
        <Input ref={nameField} data-testid="recorder-name" aria-label={t("item.rename")} className="h-7 max-w-md flex-1 text-xs md:text-xs" maxLength={RECORDING_NAME_MAX} value={naming} disabled={saving}
          onFocus={event => event.target.select()} onChange={event => setNaming(event.target.value)}
          onKeyDown={event => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); setNaming(null); } }} />
        <span className="text-xs text-muted-foreground">{item.fileName.match(/\.[^.]+$/)?.[0]}</span>
        <Button type="submit" size="sm" data-testid="recorder-name-save" disabled={saving || !naming.trim()}>{t("item.rename_save")}</Button>
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setNaming(null)}>{t("item.rename_cancel")}</Button>
      </form>}</DialogTransition>
      <DialogTransition transitionKey={player ? "player" : ""}>{player}</DialogTransition>
      {item.inputLabel !== undefined ? <p data-testid="recording-input" className="mt-0.5 truncate pl-[23px] text-[11px] text-muted-foreground">{item.mix ? t("dual.title") : t("input.source")} · {item.inputLabel || t("input.default")}</p> : null}
      {item.tracks?.length ? <div className="flex flex-wrap items-center gap-1 pl-5">
        {item.tracks.map(role => <Button size="sm" className="h-6 px-1.5 text-[11px]" variant="ghost" key={role}
          data-testid={"recording-track-" + role} title={t("item.reveal")} onClick={() => onTrack(role)}>
          <FolderOpen />{role === "system" ? t("input.system") : t("input.source")} · WAV
        </Button>)}
      </div> : null}
      {item.gaps?.length ? <Gaps gaps={item.gaps} jump={quiet || !item.fileAvailable ? undefined : onGap} /> : null}
      {note ? <p data-testid="recorder-item-note" className="mt-0.5 pl-[23px] text-[11px] leading-relaxed text-muted-foreground">{note}</p> : null}
    </TaskRow>
  );
}

/** Where one of the two sources was missing and silence stands in for it. */
function Gaps({ gaps, jump }: { jump?: (seconds: number) => void; gaps: NonNullable<RecordingItem["gaps"]> }) {
  const { t } = useTranslation("recorder");
  const [open, setOpen] = useState(false);
  return <div className="mt-0.5 pl-[17px] text-[11px] text-amber-700 dark:text-amber-400">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
      className="flex items-center gap-1 rounded-md px-1.5 py-0.5 outline-none transition-colors hover:bg-amber-500/10 focus-visible:ring-2 focus-visible:ring-ring">
      {t("dual.gap")} · {gaps.length}<ChevronDown aria-hidden className={"size-3 transition-transform duration-200 motion-reduce:transition-none" + (open ? " rotate-180" : "")} />
    </button>
    <DialogMotionRegion open={open} fade innerClassName="px-1.5 py-1 leading-5 tabular-nums">
      <div className="max-h-40 overflow-auto">{gaps.map((gap, i) => <button type="button" key={i} data-testid="recorder-gap"
        className="flex items-center gap-1 rounded-md px-1 py-1 text-left enabled:hover:bg-amber-500/10" disabled={!jump}
        title={t("monitor.replay")} onClick={() => jump?.(gap.start / 48000)}>
        {jump && <Play className="size-3" />}{t("monitor.missing", { source: t(gap.role === "system" ? "input.system" : "input.source"), seconds: +(gap.frames / 48000).toFixed(2) })}
        <span>· {formatClock(gap.start / 48)}</span>
      </button>)}</div>
    </DialogMotionRegion>
  </div>;
}
