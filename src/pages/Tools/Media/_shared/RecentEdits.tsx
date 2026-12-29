import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { History, X } from "lucide-react";
import { formatTime } from "@/audio-editor/timeline";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";
import { cn } from "@/lib/utils";
import type { Recent, RecentApi } from "@/media-editing/contract";
import { relativeTime } from "@/pages/components/notification-center/relative-time";
import { showToast } from "@/utils/toast";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";
import { ToolPanel } from "../../_shared/ui/ToolPanel";
import { FADE, MOVE, Swap } from "./controls";

/** The edits kept from before. They are read again whenever another project opens. */
export function useRecentEdits<Project>(api: RecentApi<Project> & { supported: boolean } | undefined, project: string | undefined) {
  const { t } = useTranslation("recorder");
  const [items, setItems] = useState<Recent[]>([]);
  // A slow drive can finish a previous list request after a newer project or a forget action.
  const revision = useRef(0);
  const refresh = useCallback(() => {
    const request = ++revision.current;
    if (api?.supported) void api.recent().then(next => {
      if (request === revision.current) setItems(next);
    }, () => undefined);
  }, [api]);
  useEffect(refresh, [refresh, project]);
  function forget(key: string) {
    revision.current++;
    setItems(previous => previous.filter(item => item.key !== key));
    api!.forget(key).catch(() => { showToast(t("editor.forget_error"), "error"); refresh(); });
  }
  /** The file is there but not the one that was edited: the next click asks for it. */
  const lost = (key: string) => {
    revision.current++;
    setItems(previous => previous.map(item => item.key === key ? { ...item, missing: true } : item));
  };
  return { items, refresh, forget, lost };
}
type Edits = ReturnType<typeof useRecentEdits>;
type ListProps = { edits: Edits; icon: ReactNode; disabled: boolean; open: (item: Recent) => void };

function List({ edits, icon, disabled, open }: ListProps) {
  return <ul data-testid="recent-list" className="flex flex-col">
    <AnimatePresence initial={false}>
      {edits.items.map(item => <Row key={item.key} item={item} icon={icon} disabled={disabled} open={() => open(item)} forget={() => edits.forget(item.key)} />)}
    </AnimatePresence>
  </ul>;
}

function Row({ item, icon, disabled, open, forget }: { item: Recent; icon: ReactNode; disabled: boolean; open: () => void; forget: () => void }) {
  const { t, i18n } = useTranslation("recorder");
  const [asking, setAsking] = useState(false);
  const reduce = useReducedMotionPreference();
  const present = useIsPresent();
  const { name, folder, frames, at, current, missing, picture } = item;
  return <motion.li data-testid={present ? "recent-item" : undefined} data-missing={missing} inert={!present} className="overflow-hidden"
    exit={{ opacity: 0, height: reduce ? undefined : 0 }} transition={reduce ? { duration: 0.12 } : { ...MOVE, opacity: FADE }}>
    <div className={cn("group relative flex items-center rounded-lg transition-colors", !current && !asking && "focus-within:bg-muted hover:bg-muted")}>
      <button type="button" data-testid="recent-open" title={name} disabled={disabled || current || asking} onClick={open}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg p-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className={cn("flex h-9 w-14 shrink-0 items-center justify-center overflow-hidden rounded-md bg-[color-mix(in_oklab,var(--tool-media)_12%,var(--card))] text-[var(--tool-media)] [&>svg]:size-4", missing && "opacity-50 grayscale")}>
          {picture ? <img src={picture} alt="" draggable={false} className="size-full object-cover" /> : icon}
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate text-[13px] leading-[18px]", missing && "text-muted-foreground")}>{name}</span>
          <span className={cn("block truncate text-[11px] leading-4 tabular-nums text-muted-foreground", missing && !asking && "text-amber-700 dark:text-amber-400")}>
            {asking ? t("editor.forget_hint") : missing ? t("editor.recent_missing") : [formatTime(frames).replace(/\.\d+$/, ""), folder, relativeTime(at, Date.now(), i18n.language, t("editor.just_now"))].filter(Boolean).join(" · ")}
          </span>
        </span>
      </button>
      {current ? <span className="shrink-0 px-2 text-[11px] text-[var(--tool-media)]">{t("editor.recent_current")}</span> :
        <Swap id={asking ? "ask" : "remove"} className="flex shrink-0 items-center gap-1 pr-1.5">
          {asking ? <>
            <Button size="sm" variant="ghost" className="h-7" onClick={() => setAsking(false)}>{t("item.rename_cancel")}</Button>
            <Button size="sm" variant="outline" autoFocus data-testid="recent-forget-confirm" className="h-7 text-destructive hover:text-destructive" onClick={forget}>{t("editor.forget_confirm")}</Button>
          </> : <StudioIconButton data-testid="recent-forget" label={t("editor.forget")} disabled={disabled} onClick={() => setAsking(true)}
            className="opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"><X /></StudioIconButton>}
        </Swap>}
    </div>
  </motion.li>;
}

/** Where nothing is open yet. */
export function RecentPanel(props: ListProps) {
  const { t } = useTranslation("recorder");
  if (!props.edits.items.length) return null;
  return <ToolPanel title={t("editor.recent")} icon={History} bodyClassName="p-1.5"><List {...props} /></ToolPanel>;
}

/** Beside "Open file", while something else is open. */
export function RecentButton(props: ListProps) {
  const { t } = useTranslation("recorder");
  const [shown, setShown] = useState(false);
  const { edits, disabled, open } = props;
  if (!edits.items.some(item => !item.current)) return null;
  return <Popover open={shown} onOpenChange={value => { if (value) edits.refresh(); setShown(value); }}>
    <PopoverTrigger asChild><Button size="sm" variant="ghost" data-testid="recent-button" disabled={disabled}><History />{t("editor.recent")}</Button></PopoverTrigger>
    <PopoverContent align="end" className="max-h-[min(420px,var(--radix-popover-content-available-height))] w-[min(400px,calc(100vw-24px))] overflow-y-auto overscroll-contain p-1.5">
      <List {...props} open={item => { setShown(false); open(item); }} />
    </PopoverContent>
  </Popover>;
}
