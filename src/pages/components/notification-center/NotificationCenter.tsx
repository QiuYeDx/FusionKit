import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { AnimatePresence, motion, useAnimationControls, useReducedMotion } from "motion/react";
import { Bell, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { selectUnreadCount, selectUnreadError, useNoticeCenterStore, type NoticeItem } from "@/store/useNoticeCenterStore";
import { toast } from "@/utils/toast";
import { OVERWRITE_RECOVERY_TOAST_ID, useOverwriteRecoveryDialog, usePendingOverwriteRecoveryCount } from "@/components/local-subtitle/overwrite-recovery-view";
import AgentView from "./AgentView";
import NoticesView from "./NoticesView";
import PendingView from "./PendingView";
import { AgentGlyph, countLabel, useAgentState } from "./agent-state";

const PANEL_WIDTH = 344;
const TRIGGER_HEIGHT = 28;
const SHELL_SPRING = { type: "spring" as const, duration: 0.38, bounce: 0 };
const CONTENT_EASE = [0.22, 1, 0.36, 1] as const;
// Closing: ease-in-out keeps the panel readable while the shrinking shell clips it. An ease-out fade empties
// the shell within a few frames and leaves it blank until the capsule's content arrives.
const LEAVE_EASE = [0.4, 0, 0.2, 1] as const;
// The shell grows toward the lower left and collapses toward the upper right, and each group of content moves
// along with it. Opening: the capsule's content leaves toward the lower left, the panel's arrives from the upper
// right. Closing: both run back toward the upper right, so the capsule's content returns from where it left
// instead of travelling against the collapse.
const TRIGGER_OFFSET = { x: -4, y: 4 };
const PANEL_OFFSET = { x: 6, y: -8 };
const REST_SHADOW = "0 0px 0px 0px rgb(0 0 0 / 0)";
const OPEN_SHADOW = "0 18px 48px -16px rgb(0 0 0 / 0.35)";
/** How long after closing the notices count as read: the panel is still showing them while it folds. */
const READ_DELAY_MS = 450;

/** A plain number beside its icon: the title bar stays calm, and only an unread error turns red. */
const COUNT = "text-[11px] font-medium leading-none tabular-nums";
const CAPSULE = "flex h-[26px] min-w-[26px] items-center justify-center gap-2.5 whitespace-nowrap rounded-full px-1.5 text-xs";

/**
 * The top-right capsule and the notification center it grows into.
 *
 * The capsule is one button: the external agents' glyph (while one is connected or changes await a look) and the
 * bell, each with a count of what is new. Clicking it grows it in place into one panel without tabs: the agents
 * that are live now in a card on top, then the notices, newest first.
 */
export default function NotificationCenter() {
  const { t } = useTranslation("setting");
  const { t: tc } = useTranslation("common");
  const navigate = useNavigate();
  const location = useLocation();
  const previousLocation = useRef(location.key);
  const reduceMotion = useReducedMotion();
  const { status, running, total, count, waiting, present } = useAgentState();
  const unread = useNoticeCenterStore(selectUnreadCount);
  const unreadError = useNoticeCenterStore(selectUnreadError);
  /** Work that waits for the user: counted until it is done, not until it was seen. */
  const pending = usePendingOverwriteRecoveryCount();
  const openPending = useOverwriteRecoveryDialog((state) => state.setOpen);
  const { t: ts } = useTranslation("subtitle");
  const badge = unread + pending;
  const newest = useNoticeCenterStore((state) => state.items[0]);

  const [open, setOpen] = useState(false);
  const [interactive, setInteractive] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [triggerWidth, setTriggerWidth] = useState(0);
  const [panelHeight, setPanelHeight] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  /** What "Clear" just took away, so it can be put back until the panel closes. */
  const [cleared, setCleared] = useState<NoticeItem[] | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const readTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const bell = useAnimationControls();
  const rungFor = useRef(newest ? `${newest.key}:${newest.at}` : null);

  const close = useCallback((restoreFocus = true) => {
    const seen = useNoticeCenterStore.getState().items;
    clearTimeout(readTimer.current);
    readTimer.current = setTimeout(() => useNoticeCenterStore.getState().markAllRead(seen), READ_DELAY_MS);
    setInteractive(false);
    setOpen(false);
    if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
  }, []);

  // A notice action can navigate while the panel is open.
  useEffect(() => {
    if (previousLocation.current !== location.key && open) close(false);
    previousLocation.current = location.key;
  }, [location.key, open, close]);

  // Both sizes follow their content: the capsule's counts, the panel's rows.
  useLayoutEffect(() => {
    const measure = measureRef.current;
    const panel = panelRef.current;
    if (!measure || !panel) return;
    const read = () => {
      setTriggerWidth(Math.ceil(measure.getBoundingClientRect().width));
      setPanelHeight(Math.ceil(panel.getBoundingClientRect().height));
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(measure); observer.observe(panel);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    setCleared(null);
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    const onPointer = (event: PointerEvent) => { if (!rootRef.current?.contains(event.target as Node)) close(false); };
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); close(); } };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    return () => { clearInterval(timer); document.removeEventListener("pointerdown", onPointer, true); document.removeEventListener("keydown", onKey, true); };
  }, [open, close]);

  // The capsule unmounts while the panel is open, so focus goes to the panel itself: Tab continues inside it,
  // and opening with the mouse does not draw a focus ring on some button nobody chose.
  useEffect(() => {
    if (!interactive) return;
    const active = document.activeElement;
    if (!active || active === document.body) panelRef.current?.focus({ preventScroll: true });
  }, [interactive]);

  // Toasts share the top-right corner: while the panel is open they make room under it.
  useEffect(() => {
    const push = open && panelHeight ? `${panelHeight - TRIGGER_HEIGHT + 8}px` : "0px";
    document.documentElement.style.setProperty("--titlebar-panel-push", push);
    return () => { document.documentElement.style.setProperty("--titlebar-panel-push", "0px"); };
  }, [open, panelHeight]);

  // The panel shows what waits in a row of its own, so the toast saying the same goes.
  useEffect(() => { if (open && pending > 0) toast.dismiss(OVERWRITE_RECOVERY_TOAST_ID); }, [open, pending]);

  // Notices count as read once the list has been on screen: the dots stay while it is open and fold away with it.
  useEffect(() => {
    if (!open) return;
    clearTimeout(readTimer.current);
  }, [open]);
  useEffect(() => () => clearTimeout(readTimer.current), []);

  // A new notice while the capsule is showing: the bell rings once.
  useEffect(() => {
    if (!newest || newest.read || open || reduceMotion) return;
    const stamp = `${newest.key}:${newest.at}`;
    if (rungFor.current === stamp) return;
    rungFor.current = stamp;
    void bell.start({ rotate: [0, -16, 13, -9, 5, 0], transition: { duration: 0.7, ease: "easeOut" } });
  }, [newest, open, reduceMotion, bell]);

  const agentLabel = [
    count ? t("external_agent.titlebar", { count }) : null,
    total ? t("external_agent.activity.titlebar.unseen", { count: total }) : null,
    waiting ? t("external_agent.activity.titlebar.pending") : running ? t("external_agent.activity.titlebar.running") : null,
    t("external_agent.activity.titlebar.open"),
  ].filter(Boolean).join(" · ");
  const bellLabel = [tc("notification_center.title"), pending ? ts("local_transcriber.overwrite_recovery.notice_title", { count: pending }) : null, unread ? tc("notification_center.unread", { count: unread }) : null].filter(Boolean).join(" · ");

  // The hidden copy that measures the capsule carries no test ids, so each id stays unique.
  const capsule = (measuring = false) => <>
    {present && (
      <span className="flex items-center gap-1.5" title={agentLabel} data-testid={measuring ? undefined : "titlebar-external-agent"}
        data-state={waiting ? "waiting" : running ? "running" : count ? "connected" : "idle"}>
        <AgentGlyph waiting={waiting} running={running} connected={count > 0} />
        {total > 0 && <span className={COUNT} data-testid={measuring ? undefined : "titlebar-external-unseen"}>{countLabel(total)}</span>}
      </span>
    )}
    <span className="flex items-center gap-1" title={bellLabel}>
      {measuring ? <Bell className="size-3.5" /> : <motion.span className="flex origin-top" animate={bell}><Bell className="size-3.5" /></motion.span>}
      {badge > 0 && <span className={cn(COUNT, unreadError ? "text-destructive" : pending > 0 && "text-amber-600 dark:text-amber-400")} data-testid={measuring ? undefined : "titlebar-notifications-unread"}>{countLabel(badge)}</span>}
    </span>
  </>;
  const capsuleClass = cn(CAPSULE, (present || badge > 0) && "px-2.5");

  const go = (path: string) => { close(false); navigate(path); };
  const clearAll = () => {
    setCleared(useNoticeCenterStore.getState().items);
    useNoticeCenterStore.getState().clear();
    panelRef.current?.focus({ preventScroll: true });
  };
  const undoClear = () => {
    if (cleared) useNoticeCenterStore.getState().restore(cleared);
    setCleared(null);
    panelRef.current?.focus({ preventScroll: true });
  };

  const transition = reduceMotion ? { duration: 0 } : SHELL_SPRING;
  const width = open ? PANEL_WIDTH : triggerWidth || TRIGGER_HEIGHT;
  const height = open ? panelHeight || TRIGGER_HEIGHT : TRIGGER_HEIGHT;

  return (
    // The anchor keeps the capsule's place; the shell grows from its top-right corner.
    <div ref={rootRef} className="app-region-no-drag relative isolate" style={{ width: triggerWidth || TRIGGER_HEIGHT, height: TRIGGER_HEIGHT }}
      data-testid="titlebar-external-agent-root" data-open={open || undefined}>
      {/* The shell's border is part of its size, so the copy has one too. */}
      <div ref={measureRef} aria-hidden className="pointer-events-none invisible absolute right-0 top-0 w-max border border-transparent">
        <div className={capsuleClass}>{capsule(true)}</div>
      </div>

      {/* The shell is a no-drag region of its own: the title bar underneath is a drag region, and the panel is far
          bigger than the capsule's anchor, so without this a real mouse hits the bar instead of the panel's header. */}
      <motion.div data-testid="titlebar-external-shell"
        className={cn("app-region-no-drag absolute right-0 top-0 overflow-hidden border bg-background/60 backdrop-blur-md transition-colors duration-200",
          open ? "border-border/70" : hovered ? "border-border/80" : "border-border/40")}
        initial={false}
        animate={{ width, height, borderRadius: open ? 16 : 14, boxShadow: open ? OPEN_SHADOW : REST_SHADOW }}
        transition={transition}
        onAnimationComplete={() => { if (open) setInteractive(true); }}
        onHoverStart={() => setHovered(true)} onHoverEnd={() => setHovered(false)}
      >
        {/* Closed, a hover tint over the whole capsule; open, the panel's own surface over the glass. */}
        <motion.div aria-hidden className="pointer-events-none absolute inset-0 bg-muted" initial={false}
          animate={{ opacity: hovered && !open ? 1 : 0 }} transition={reduceMotion ? { duration: 0 } : { duration: 0.16, ease: CONTENT_EASE }} />
        <motion.div aria-hidden className="pointer-events-none absolute inset-0 bg-popover" initial={false}
          animate={{ opacity: open ? 1 : 0 }} transition={reduceMotion ? { duration: 0 } : open ? { duration: 0.24, ease: CONTENT_EASE } : { duration: 0.3, ease: LEAVE_EASE }} />

        <AnimatePresence initial={false}>
          {!open && (
            <motion.button key="trigger" ref={triggerRef} type="button" aria-label={present ? `${bellLabel} · ${agentLabel}` : bellLabel}
              aria-expanded={false} aria-haspopup="dialog" data-testid="titlebar-notifications" data-unread={unread || undefined}
              className={cn(capsuleClass, "absolute right-0 top-0 text-foreground/80 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring")}
              onPointerDown={(event) => event.preventDefault()} onClick={() => { setInteractive(false); setOpen(true); }}
              initial={reduceMotion ? false : { opacity: 0, ...TRIGGER_OFFSET }}
              animate={{ opacity: 1, x: 0, y: 0, transition: reduceMotion ? { duration: 0 } : { duration: 0.2, delay: 0.06, ease: CONTENT_EASE } }}
              exit={{ opacity: 0, ...TRIGGER_OFFSET, transition: reduceMotion ? { duration: 0 } : { duration: 0.12, ease: CONTENT_EASE } }}>
              {capsule()}
            </motion.button>
          )}
        </AnimatePresence>

        {/* Always mounted so its height is known before the first open; hidden from input until the shell has grown. */}
        {/* Only the open panel is a dialog: a closed one counted as open would block page drops and Escape. */}
        <motion.div ref={panelRef} tabIndex={-1} role={open ? "dialog" : undefined} aria-modal={open ? false : undefined}
          aria-label={open ? tc("notification_center.title") : undefined} data-testid="titlebar-external-panel"
          className="absolute right-0 top-0 text-[13px] outline-none" style={{ width: PANEL_WIDTH - 2 }}
          initial={false}
          animate={{ opacity: open ? 1 : 0, x: open ? 0 : PANEL_OFFSET.x, y: open ? 0 : PANEL_OFFSET.y }}
          transition={reduceMotion ? { duration: 0 } : open ? { duration: 0.2, ease: CONTENT_EASE } : { duration: 0.18, ease: LEAVE_EASE }}
          inert={!interactive || undefined} aria-hidden={!open || undefined}>
          {/* The same header as the conversation list at the top left: 40px, a title, 28px buttons 6px from the corner. */}
          <div className="flex h-10 items-center gap-1 pl-5 pr-1.5">
            <h2 className="min-w-0 truncate text-sm font-medium">{tc("notification_center.heading")}</h2>
            {unread > 0 && <span className="ml-1 text-xs tabular-nums text-muted-foreground" title={tc("notification_center.unread", { count: unread })}>{countLabel(unread)}</span>}
            <span className="ml-auto flex shrink-0 items-center gap-0.5">
              {newest && <Button type="button" variant="ghost" size="sm" className="h-7 rounded-smooth-md px-2 text-xs font-normal text-muted-foreground hover:text-foreground"
                data-testid="notification-clear" onClick={clearAll}>{tc("notification_center.clear")}</Button>}
              <Button type="button" variant="ghost" size="icon-sm" className="size-7 rounded-smooth-md text-muted-foreground hover:text-foreground" aria-label={tc("notification_center.close")}
                data-testid="titlebar-external-close" onClick={() => close()}><X className="size-4" /></Button>
            </span>
          </div>
          {pending > 0 && <PendingView count={pending} onOpen={() => { close(false); openPending(true); }} />}
          {(present || status?.enabled) && <AgentView now={now} onGo={go} />}
          <NoticesView now={now} quietWhenEmpty={pending > 0} onUndoClear={cleared?.length ? undoClear : undefined} />
        </motion.div>
      </motion.div>
    </div>
  );
}
