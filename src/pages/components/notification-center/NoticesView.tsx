import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Bell, Bot, CheckCheck, CircleCheck, Info, OctagonX, Trash2, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { StudioScrollFade } from "@/pages/Tools/Subtitle/SubtitleStudio/StudioScrollFade";
import { cn } from "@/lib/utils";
import { selectUnreadCount, useNoticeCenterStore, type NoticeItem, type NoticeKind } from "@/store/useNoticeCenterStore";
import NoticeEmpty from "./NoticeEmpty";
import { relativeTime } from "./relative-time";

const CONTENT_EASE = [0.22, 1, 0.36, 1] as const;
const LIST_MAX_HEIGHT = 320;

const KIND_STYLE: Record<NoticeKind, { icon: LucideIcon; tone: string }> = {
  success: { icon: CircleCheck, tone: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400" },
  error: { icon: OctagonX, tone: "bg-destructive/10 text-destructive" },
  warning: { icon: TriangleAlert, tone: "bg-amber-500/12 text-amber-600 dark:text-amber-400" },
  info: { icon: Info, tone: "bg-muted text-muted-foreground" },
  default: { icon: Info, tone: "bg-muted text-muted-foreground" },
};

function NoticeRow({ item, now, actionLabel }: { item: NoticeItem; now: number; actionLabel?: string }) {
  const { t, i18n } = useTranslation("common");
  const reduceMotion = useReducedMotion();
  const remove = useNoticeCenterStore((state) => state.remove);
  const runAction = useNoticeCenterStore((state) => state.runAction);
  const style = KIND_STYLE[item.kind];
  const Icon = item.source === "external-agent" ? Bot : style.icon;
  const tone = item.source === "external-agent" ? KIND_STYLE.default.tone : style.tone;
  const time = relativeTime(item.at, now, i18n.language, t("notification_center.just_now"));

  return (
    // Entering and leaving rows grow and fold their own height, so the rows around them slide instead of jumping.
    <motion.div
      className="overflow-hidden"
      initial={reduceMotion ? false : { height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1, transition: reduceMotion ? { duration: 0 } : { height: { duration: 0.28, ease: CONTENT_EASE }, opacity: { duration: 0.2, delay: 0.06 } } }}
      exit={{ height: 0, opacity: 0, transition: reduceMotion ? { duration: 0 } : { height: { duration: 0.22, ease: CONTENT_EASE }, opacity: { duration: 0.14 } } }}
    >
      <div className="pb-0.5">
        <div className="group relative flex gap-2.5 rounded-smooth-md px-2 py-2 transition-colors hover:bg-muted/60 focus-within:bg-muted/60"
          data-testid="notification-item" data-kind={item.kind} data-read={item.read || undefined}>
          <span aria-hidden className={cn("mt-px flex size-6 shrink-0 items-center justify-center rounded-full", tone)}>
            <Icon className="size-3.5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-start gap-2">
              <p className="min-w-0 flex-1 break-words text-[13px] leading-[18px] [overflow-wrap:anywhere] line-clamp-3" title={item.title}>
                {item.title}
                {item.count > 1 && <span className="ml-1.5 text-[11px] tabular-nums text-muted-foreground" data-testid="notification-count">×{item.count}</span>}
              </p>
              {/* The time and the remove button share one cell: hovering swaps them without moving the title. */}
              <span className="grid shrink-0 items-center">
                <span className="col-start-1 row-start-1 flex h-[18px] items-center justify-end gap-1.5 whitespace-nowrap text-[11px] text-muted-foreground transition-opacity duration-150 group-hover:opacity-0 group-focus-within:opacity-0">
                  {!item.read && <span aria-hidden className="size-1.5 rounded-full bg-primary" data-testid="notification-unread-dot" />}
                  <time dateTime={new Date(item.at).toISOString()} title={new Date(item.at).toLocaleString(i18n.language)} className="tabular-nums">{time}</time>
                </span>
                <button type="button" aria-label={t("notification_center.dismiss")} title={t("notification_center.dismiss")}
                  data-testid="notification-dismiss"
                  className="col-start-1 row-start-1 flex size-[18px] items-center justify-center justify-self-end rounded-full text-muted-foreground opacity-0 outline-none transition-[opacity,color,background-color] duration-150 hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100"
                  onClick={() => remove(item.key)}>
                  <X className="size-3" />
                </button>
              </span>
            </div>
            {item.description && <p className="mt-0.5 break-words text-[12px] leading-4 text-muted-foreground [overflow-wrap:anywhere] line-clamp-3">{item.description}</p>}
            {actionLabel && (
              <button type="button" data-testid="notification-action"
                className="mt-1.5 inline-flex h-6 items-center rounded-smooth-md border bg-background/60 px-2 text-[12px] font-medium outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => runAction(item.key)}>
                {actionLabel}
              </button>
            )}
          </div>
        </div>
      </div>
    </motion.div>
  );
}

/** The notification list with its footer, or a quiet empty state. */
export default function NoticesView({ now }: { now: number }) {
  const { t } = useTranslation("common");
  const reduceMotion = useReducedMotion();
  const items = useNoticeCenterStore((state) => state.items);
  const actions = useNoticeCenterStore((state) => state.actions);
  const unread = useNoticeCenterStore(selectUnreadCount);
  const markAllRead = useNoticeCenterStore((state) => state.markAllRead);
  const clear = useNoticeCenterStore((state) => state.clear);
  const empty = items.length === 0;

  return (
    // Pop-layout: the leaving state fades where it stands while the arriving one takes the place, so the panel
    // starts resizing at once instead of after the old content is gone. The wrapper is what the leaver is placed against.
    <div className="relative">
    <AnimatePresence mode="popLayout" initial={false}>
      {empty ? (
        <motion.div key="empty"
          initial={reduceMotion ? false : { opacity: 0 }} animate={{ opacity: 1, transition: { duration: reduceMotion ? 0 : 0.2, delay: reduceMotion ? 0 : 0.04 } }}
          exit={{ opacity: 0, transition: { duration: reduceMotion ? 0 : 0.12 } }}>
          <NoticeEmpty icon={Bell} title={t("notification_center.empty_title")} hint={t("notification_center.empty_hint")} testId="notification-empty" />
        </motion.div>
      ) : (
        <motion.div key="list"
          initial={reduceMotion ? false : { opacity: 0 }} animate={{ opacity: 1, transition: { duration: reduceMotion ? 0 : 0.2, delay: reduceMotion ? 0 : 0.04 } }}
          exit={{ opacity: 0, transition: { duration: reduceMotion ? 0 : 0.12 } }}>
          <StudioScrollFade maxHeight={LIST_MAX_HEIGHT} className="[--studio-scroll-fade-surface:var(--popover)]" contentClassName="py-1.5 pl-1.5 pr-0">
            <div data-testid="notification-list">
              <AnimatePresence initial={false}>
                {items.map((item) => <NoticeRow key={item.key} item={item} now={now} actionLabel={actions[item.key]?.label} />)}
              </AnimatePresence>
            </div>
          </StudioScrollFade>
          <div className="flex items-center gap-1.5 border-t p-2">
            <Button type="button" variant="outline" size="sm" className="h-8 flex-1 gap-1.5 text-[12.5px]" disabled={unread === 0}
              data-testid="notification-read-all" onClick={markAllRead}>
              <CheckCheck />{t("notification_center.mark_all_read")}
            </Button>
            <Button type="button" variant="outline" size="sm" className="h-8 flex-1 gap-1.5 text-[12.5px]"
              data-testid="notification-clear" onClick={clear}>
              <Trash2 />{t("notification_center.clear")}
            </Button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
    </div>
  );
}
