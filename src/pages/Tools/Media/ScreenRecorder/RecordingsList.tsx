import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { AnimatePresence, useIsPresent } from "motion/react";
import { Captions, ChevronUp, CircleAlert, Ellipsis, Eraser, ExternalLink, FileVideoCamera, FolderOpen, History, LoaderCircle, Play, RefreshCw, RotateCcw, Scissors, Shuffle, Trash2, X } from "lucide-react";
import ConfirmDialog from "@/components/ConfirmDialog";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { MEDIA_CONVERTER_ROUTE, VIDEO_TRIMMER_ROUTE } from "@/constants/router";
import { SCREEN_LIMITS, type ScreenItem, type ScreenSnapshot } from "@/screen-recorder/contract";
import { screenErrorCodeOf, type ScreenRecorderController } from "@/services/screen-recorder/controller";
import { showToast, toast } from "@/utils/toast";
import { isMediaConverterSupported } from "../../_shared/toolMeta";
import { ToolPanel } from "../../_shared/ui/ToolPanel";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";
import { StudioTaskQueue } from "../../Subtitle/SubtitleStudio/StudioTaskQueue";
import { TaskRow } from "../_shared/controls";
import { useTranscribe } from "../_shared/useTranscribe";
import { formatBytes, formatDurationMs } from "../MediaConverter/format";
import { ERROR_LABELS, isMac, STATUS_LABELS, warningLabel } from "./labels";

/** Earlier recordings, newest first: watch one, take it to the next tool, or save what the last run left. */
export function RecordingsList({ snapshot, controller }: { snapshot: ScreenSnapshot | null; controller: ScreenRecorderController }) {
  const { t } = useTranslation("screen");
  const navigate = useNavigate();
  const transcribe = useTranscribe();
  const items = snapshot?.recordings ?? [];
  const [watched, setWatched] = useState<{ id: string; url: string } | null>(null);
  const [trashing, setTrashing] = useState<ScreenItem | null>(null);
  const [removing, setRemoving] = useState<ScreenItem | null>(null);
  const perform = (work: () => Promise<unknown>) => { work().catch(error => showToast(t(ERROR_LABELS[screenErrorCodeOf(error)]), "error")); };
  const mac = isMac();

  const convert = async ({ id, fileName }: ScreenItem) => {
    const { itemId, duplicate } = await controller.call("openInConverter", { id });
    (duplicate ? toast.info : toast.success)(t(duplicate ? "toast.already_in_converter" : "toast.added_to_converter"), {
      id: `screen-convert-${itemId}`, description: fileName, duration: 8000,
      action: { label: t("toast.open_converter"), onClick: () => navigate(MEDIA_CONVERTER_ROUTE, { state: { recordingItemId: itemId } }) },
    });
  };
  /** The trimmer reads the whole file before it can show it. */
  const [opening, setOpening] = useState<string | null>(null);
  const edit = async (id: string) => {
    if (opening) return;
    setOpening(id);
    try {
      const { path } = await controller.call("source", { id });
      try { await window.videoTrimmer!.open(path); } catch { showToast(t("item.edit_failed"), "error"); return; }
      navigate(VIDEO_TRIMMER_ROUTE);
    } finally { setOpening(null); }
  };

  return <ToolPanel icon={History} title={t("list.title")}
    badge={items.length ? <span className="text-xs font-normal tabular-nums text-muted-foreground">{items.length}</span> : undefined}
    actions={items.length ? <Button type="button" size="sm" variant="ghost" data-testid="screen-clear" title={t("list.clear_hint")} disabled={!items.some(item => item.status === "done")}
      onClick={() => perform(async () => { const { removed } = await controller.call("clearFinished", {}); showToast(t("toast.cleared", { count: removed }), "success"); })}><Eraser />{t("list.clear")}</Button> : undefined}
    footer={items.length ? <p className="py-1 text-[11px] leading-relaxed text-muted-foreground">{t("list.retention", { count: SCREEN_LIMITS.historyItems })}</p> : undefined}>
    <DialogTransition transitionKey="empty">{items.length ? null : <p data-testid="screen-empty" className="px-3 py-8 text-center text-xs leading-5 text-muted-foreground">{t("list.empty")}</p>}</DialogTransition>
    <StudioTaskQueue data-testid="screen-list" aria-label={t("list.title")} className={items.length ? "" : "hidden"}>
      <AnimatePresence initial={false}>
        {items.map(item => {
          const { id } = item, open = watched?.id === id;
          return <Row key={id} item={item} open={open} opening={opening}
            player={open ? <video data-testid="screen-player" src={watched.url} controls autoPlay className="mt-2 max-h-[420px] w-full rounded-smooth-lg bg-black" onError={() => showToast(t("item.play_failed"), "error")} /> : null}
            onPlay={() => { if (open) setWatched(null); else perform(async () => setWatched({ id, ...await controller.call("listen", { id }) })); }}
            onEdit={() => perform(() => edit(id))}
            onTranscribe={() => perform(async () => transcribe((await controller.call("source", { id })).path))}
            onReveal={() => perform(() => controller.call("reveal", { id }))}
            onOutside={() => perform(() => controller.call("open", { id }))}
            onConvert={() => perform(() => convert(item))}
            onRecover={() => perform(() => controller.call("recover", { id }))}
            onRemove={() => { if (item.status === "done") perform(() => controller.call("remove", { id })); else setRemoving(item); }}
            onTrash={() => setTrashing(item)} />;
        })}
      </AnimatePresence>
    </StudioTaskQueue>
    <ConfirmDialog open={!!trashing} onOpenChange={next => { if (!next) setTrashing(null); }} title={t(mac ? "item.trash_mac" : "item.trash")} description={trashing?.fileName ?? ""} confirmText={t(mac ? "item.trash_mac" : "item.trash")}
      onConfirm={() => { if (!trashing) return; const { id } = trashing;
        // The page lets go of the file first: Windows does not move one that is being read.
        setWatched(previous => previous?.id === id ? null : previous);
        perform(() => controller.call("trash", { id })); }} />
    <ConfirmDialog open={!!removing} onOpenChange={next => { if (!next) setRemoving(null); }} title={t("item.delete_unfinished")} description={t("item.delete_unfinished_body")} confirmText={t("item.delete_unfinished")}
      onConfirm={() => { if (removing) perform(() => controller.call("remove", { id: removing.id })); }} />
  </ToolPanel>;
}

function Row({ item, open, opening, player, onPlay, onEdit, onTranscribe, onReveal, onOutside, onConvert, onRecover, onRemove, onTrash }: {
  item: ScreenItem; open: boolean; opening: string | null; player: ReactNode; onPlay: () => void; onEdit: () => void; onTranscribe: () => void; onReveal: () => void; onOutside: () => void;
  onConvert: () => void; onRecover: () => void; onRemove: () => void; onTrash: () => void;
}) {
  const { t, i18n } = useTranslation("screen");
  const present = useIsPresent();
  const there = item.status === "done" && item.fileAvailable;
  const unfinished = item.status === "failed" || item.status === "interrupted";
  const warning = warningLabel(item.warning);
  const note = item.status === "failed" && item.failure ? t(ERROR_LABELS[item.failure]) : item.status === "interrupted" ? t("item.recover_hint")
    : item.status === "done" && !item.fileAvailable ? t("item.missing") : warning ? t(warning) : null;
  const icon = item.status === "saving" ? <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
    : there ? <FileVideoCamera aria-hidden className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
    : item.status === "interrupted" ? <RotateCcw aria-hidden className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
    : <CircleAlert aria-hidden className={"size-3.5 shrink-0 " + (item.status === "failed" ? "text-destructive" : "text-muted-foreground")} />;
  const facts = [t(STATUS_LABELS[item.status]), item.durationMs ? formatDurationMs(item.durationMs, i18n.language) : null, item.sizeBytes ? formatBytes(item.sizeBytes, i18n.language) : null,
    item.width ? `${item.width} × ${item.height}` : null, item.sourceName || null].filter(Boolean);
  return <TaskRow data-testid={present ? "screen-item" : undefined} data-status={item.status} name={item.fileName} icon={icon}
    metadata={facts.map((fact, index) => <span key={index} className={index === 4 ? "max-w-56 truncate" : "tabular-nums"}>{index ? "· " : ""}{fact}</span>)}
    actions={<>
      {there && <>
        <StudioIconButton data-testid="screen-item-play" label={t(open ? "item.close" : "item.play")} aria-expanded={open} onClick={onPlay}>{open ? <ChevronUp /> : <Play />}</StudioIconButton>
        {window.videoTrimmer?.supported && item.fileName.endsWith(".mp4") && <StudioIconButton data-testid="screen-item-edit" label={t("item.edit")} disabled={opening !== null} onClick={onEdit}>{opening === item.id ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <Scissors />}</StudioIconButton>}
        {item.hasSound && <StudioIconButton data-testid="screen-item-transcribe" label={t("item.transcribe")} onClick={onTranscribe}><Captions /></StudioIconButton>}
        <StudioIconButton data-testid="screen-item-reveal" label={t("item.reveal")} onClick={onReveal}><FolderOpen /></StudioIconButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button type="button" size="icon-sm" variant="ghost" data-testid="screen-item-more" aria-label={t("item.more")} title={t("item.more")}><Ellipsis /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onOutside}><ExternalLink />{t("item.outside")}</DropdownMenuItem>
            {isMediaConverterSupported() && <DropdownMenuItem data-testid="screen-item-convert" onSelect={onConvert}><Shuffle />{t("item.convert")}</DropdownMenuItem>}
            <DropdownMenuItem data-testid="screen-item-remove" onSelect={onRemove}><X />{t("item.remove")}</DropdownMenuItem>
            <DropdownMenuItem data-testid="screen-item-trash" variant="destructive" onSelect={onTrash}><Trash2 />{t(isMac() ? "item.trash_mac" : "item.trash")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>}
      {unfinished && item.failure !== "empty_recording" && <StudioIconButton data-testid="screen-item-recover" label={t("item.recover")} onClick={onRecover}><RefreshCw /></StudioIconButton>}
      {(unfinished || item.status === "done" && !there) && <StudioIconButton data-testid="screen-item-remove" label={t(unfinished ? "item.delete_unfinished" : "item.remove")} onClick={onRemove}><X /></StudioIconButton>}
    </>}>
    <DialogTransition transitionKey={player ? "player" : ""}>{player}</DialogTransition>
    {note && <p data-testid="screen-item-note" className="mt-0.5 pl-[23px] text-[11px] leading-relaxed text-muted-foreground">{note}</p>}
  </TaskRow>;
}
