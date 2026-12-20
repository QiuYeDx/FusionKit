import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Bot, CircleCheck, Info, OctagonX, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { StudioScrollFade } from "@/pages/Tools/Subtitle/SubtitleStudio/StudioScrollFade";
import { cn } from "@/lib/utils";
import { useNoticeCenterStore, type NoticeItem, type NoticeKind } from "@/store/useNoticeCenterStore";
import { relativeTime } from "./relative-time";

const CONTENT_EASE = [0.22, 1, 0.36, 1] as const;
/** Up to about seven rows, less in a low window so the panel never runs under the bottom navigation. */
const LIST_MAX_HEIGHT = "min(384px, calc(100vh - 260px))";

/** The icon alone carries the kind; only what needs attention gets a strong colour. */
const KIND_STYLE: Record<NoticeKind, { icon: LucideIcon; tone: string }> = {
  success: { icon: CircleCheck, tone: "text-emerald-600 dark:text-emerald-400" },
  error: { icon: OctagonX, tone: "text-destructive" },
  warning: { icon: TriangleAlert, tone: "text-amber-600 dark:text-amber-400" },
  info: { icon: Info, tone: "text-muted-foreground" },
  default: { icon: Info, tone: "text-muted-foreground" },
};

function NoticeRow({ item, now, actionLabel }: { item: NoticeItem; now: number; actionLabel?: string }) {
  const { t, i18n } = useTranslation("common");
  const remove = useNoticeCenterStore((state) => state.remove);
  const runAction = useNoticeCenterStore((state) => state.runAction);
  const { icon: Icon, tone } = item.source === "external-agent" ? { icon: Bot, tone: KIND_STYLE.default.tone } : KIND_STYLE[item.kind];
  const time = relativeTime(item.at, now, i18n.language, t("notification_center.just_now"));

  return (
    <div className="group relative flex gap-2.5 rounded-smooth-md px-3 py-2 transition-colors hover:bg-muted/60 focus-within:bg-muted/60"
      data-testid="notification-item" data-kind={item.kind} data-read={item.read || undefined}>
      {/* Unread dots share one column at the row's edge, so they line up whatever the time beside the title says. */}
      {!item.read && <span aria-hidden className="absolute left-[3px] top-[15px] size-1 rounded-full bg-primary" data-testid="notification-unread-dot" />}
      <span aria-hidden className={cn("flex h-[18px] shrink-0 items-center", tone)}><Icon className="size-4" /></span>
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-3">
          <p className={cn("min-w-0 flex-1 break-words text-[13px] leading-[18px] [overflow-wrap:anywhere] line-clamp-3", !item.read && "font-medium")} title={item.title}>
            {item.title}
            {item.count > 1 && <span className="ml-1.5 text-[11px] font-normal tabular-nums text-muted-foreground" data-testid="notification-count">×{item.count}</span>}
          </p>
          {/* The time and the remove button share one cell: hovering swaps them without moving the title. */}
          <span className="grid shrink-0 items-center">
            <time dateTime={new Date(item.at).toISOString()} title={new Date(item.at).toLocaleString(i18n.language)}
              className="col-start-1 row-start-1 justify-self-end whitespace-nowrap text-[11px] leading-[18px] tabular-nums text-muted-foreground transition-opacity duration-150 group-focus-within:opacity-0 group-hover:opacity-0">{time}</time>
            <button type="button" aria-label={t("notification_center.dismiss")} title={t("notification_center.dismiss")}
              data-testid="notification-dismiss"
              className="relative col-start-1 row-start-1 flex size-[18px] items-center justify-center justify-self-end rounded-full text-muted-foreground opacity-0 outline-none transition-[opacity,color,background-color] duration-150 after:absolute after:-inset-1 hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-focus-within:opacity-100 group-hover:opacity-100"
              onClick={() => remove(item.key)}>
              <X className="size-3" />
            </button>
          </span>
        </div>
        {item.description && <p className="mt-0.5 break-words text-[12px] leading-4 text-muted-foreground [overflow-wrap:anywhere] line-clamp-3">{item.description}</p>}
        {actionLabel && (
          <button type="button" data-testid="notification-action"
            className="mt-1.5 inline-flex h-6 items-center rounded-smooth-md bg-foreground/[0.06] px-2 text-[12px] font-medium outline-none transition-colors hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring"
            onClick={event => runAction(item.key, event)}>
            {actionLabel}
          </button>
        )}
      </div>
    </div>
  );
}

/** Entering and leaving rows grow and fold their own height, so the rows around them slide instead of jumping. */
function Fold({ children, className }: { children: React.ReactNode; className?: string }) {
  const reduceMotion = useReducedMotion();
  return (
    <motion.div className="overflow-hidden"
      initial={reduceMotion ? false : { height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1, transition: reduceMotion ? { duration: 0 } : { height: { duration: 0.28, ease: CONTENT_EASE }, opacity: { duration: 0.2, delay: 0.06 } } }}
      exit={{ height: 0, opacity: 0, transition: reduceMotion ? { duration: 0 } : { height: { duration: 0.22, ease: CONTENT_EASE }, opacity: { duration: 0.14 } } }}>
      <div className={className}>{children}</div>
    </motion.div>
  );
}

/** The notices, newest first, with what came before today under its own label; or one quiet line when there are none. */
export default function NoticesView({ now, quietWhenEmpty, onUndoClear }: { now: number; /** Something above already fills the panel: no "nothing here" under it. */ quietWhenEmpty?: boolean; onUndoClear?: () => void }) {
  const { t } = useTranslation("common");
  const reduceMotion = useReducedMotion();
  const items = useNoticeCenterStore((state) => state.items);
  const actions = useNoticeCenterStore((state) => state.actions);
  const today = new Date(now).setHours(0, 0, 0, 0);
  const firstEarlier = items.findIndex((item) => item.at < today);
  const fade = {
    initial: reduceMotion ? false as const : { opacity: 0 },
    animate: { opacity: 1, transition: { duration: reduceMotion ? 0 : 0.2, delay: reduceMotion ? 0 : 0.04 } },
    exit: { opacity: 0, transition: { duration: reduceMotion ? 0 : 0.12 } },
  };

  return (
    // Pop-layout: the leaving state fades where it stands while the arriving one takes the place, so the panel
    // starts resizing at once instead of after the old content is gone. The wrapper is what the leaver is placed against.
    <div className="relative">
      <AnimatePresence mode="popLayout" initial={false}>
        {items.length === 0 && quietWhenEmpty && !onUndoClear ? <div key="quiet" className="h-0.5 w-full" /> : items.length === 0 ? (
          <motion.div key="empty" {...fade} className="w-full px-8 pb-8 pt-6 text-center" data-testid="notification-empty">
            <p className="text-[13px] leading-5 text-foreground/80">{onUndoClear ? t("notification_center.cleared") : t("notification_center.empty_title")}</p>
            {onUndoClear
              ? <button type="button" data-testid="notification-undo-clear" onClick={onUndoClear}
                  className="mt-1.5 inline-flex h-6 items-center rounded-smooth-md bg-foreground/[0.06] px-2 text-[12px] font-medium outline-none transition-colors hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring">{t("notification_center.undo_clear")}</button>
              : <p className="mt-0.5 text-[12px] leading-[18px] text-muted-foreground">{t("notification_center.empty_hint")}</p>}
          </motion.div>
        ) : (
          <motion.div key="list" {...fade} className="w-full">
            <StudioScrollFade maxHeight={LIST_MAX_HEIGHT} className="[--studio-scroll-fade-surface:var(--popover)]" contentClassName="pb-2 pl-2 pr-[calc(8px-var(--studio-scroll-gutter))]">
              <div data-testid="notification-list">
                <AnimatePresence initial={false}>
                  {items.flatMap((item, index) => [
                    index > 0 && index === firstEarlier
                      ? <Fold key="earlier" className="px-3 pb-1 pt-2.5 text-[11px] leading-4 text-muted-foreground">{t("notification_center.earlier")}</Fold> : null,
                    <Fold key={item.key} className="pb-0.5"><NoticeRow item={item} now={now} actionLabel={actions[item.key]?.label} /></Fold>,
                  ])}
                </AnimatePresence>
              </div>
            </StudioScrollFade>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
