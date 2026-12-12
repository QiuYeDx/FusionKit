import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { AnimatePresence, motion, useAnimationControls, useReducedMotion, type Variants } from "motion/react";
import { Bell, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { selectUnreadCount, selectUnreadError, useNoticeCenterStore } from "@/store/useNoticeCenterStore";
import AgentView from "./AgentView";
import NoticesView from "./NoticesView";
import { AgentGlyph, CountPill, countLabel, useAgentState } from "./agent-state";

// Two equal tabs, each with an icon, a label and a count of up to "99+"; this is the width that still fits "Notifications 99+".
const PANEL_WIDTH = 352;
const TRIGGER_HEIGHT = 28;
const SHELL_SPRING = { type: "spring" as const, duration: 0.38, bounce: 0 };
const CONTENT_EASE = [0.22, 1, 0.36, 1] as const;
// Closing: ease-in-out keeps the panel readable while the shrinking shell clips it. An ease-out fade empties
// the shell within a few frames and leaves it blank until the capsule's content arrives.
const LEAVE_EASE = [0.4, 0, 0.2, 1] as const;
const ACCELERATE = [0.4, 0, 1, 1] as const;
// The shell grows toward the lower left and collapses toward the upper right, and each group of content moves
// along with it. Opening: the capsule's content leaves toward the lower left, the panel's arrives from the upper
// right. Closing: both run back toward the upper right, so the capsule's content returns from where it left
// instead of travelling against the collapse.
const TRIGGER_OFFSET = { x: -4, y: 4 };
const PANEL_OFFSET = { x: 6, y: -8 };
const REST_SHADOW = "0 0px 0px 0px rgb(0 0 0 / 0)";
const OPEN_SHADOW = "0 18px 48px -16px rgb(0 0 0 / 0.35)";
/** Switching views slides the content a little along the tab order: the second tab (notifications) sits to the right. */
const TAB_SHIFT = 14;
/** How long after closing the notices count as read: the panel is still showing them while it folds. */
const READ_DELAY_MS = 450;

type Tab = "notifications" | "agent";
/** Same left-to-right order as the capsule's two segments (agents, then the bell), so a tab sits under its button. */
const TABS: readonly Tab[] = ["agent", "notifications"];

interface SwitchMotion { dir: 1 | -1; shift: number; instant: boolean }

const tabVariants: Variants = {
  enter: ({ dir, shift }: SwitchMotion) => ({ opacity: 0, x: dir * shift }),
  center: { opacity: 1, x: 0, transition: { opacity: { duration: 0.2, delay: 0.06, ease: CONTENT_EASE }, x: { duration: 0.3, ease: CONTENT_EASE } } },
  exit: ({ dir, shift, instant }: SwitchMotion) => ({
    opacity: 0, x: -dir * shift,
    transition: instant ? { duration: 0 } : { opacity: { duration: 0.1, ease: ACCELERATE }, x: { duration: 0.2, ease: LEAVE_EASE } },
  }),
};

/** One look at the segment buttons on the capsule; the hidden measuring copy uses the same classes. */
const SEGMENT = "flex h-[26px] items-center whitespace-nowrap rounded-full bg-transparent text-xs outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/**
 * The top-right capsule and the notification center it grows into.
 *
 * The capsule has up to two parts: the external agents (shown while one is connected or changes await a look)
 * and the bell with the number of unread notices. Clicking either grows it in place into a small panel with two
 * views, Notifications and External agents; both can be switched from the panel's tabs.
 */
export default function NotificationCenter() {
  const { t } = useTranslation("setting");
  const { t: tc, i18n } = useTranslation("common");
  const navigate = useNavigate();
  const reduceMotion = useReducedMotion();
  const { running, total, count, waiting, present } = useAgentState();
  const unread = useNoticeCenterStore(selectUnreadCount);
  const unreadError = useNoticeCenterStore(selectUnreadError);
  const newest = useNoticeCenterStore((state) => state.items[0]);

  const [open, setOpen] = useState(false);
  const [interactive, setInteractive] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [tab, setTab] = useState<Tab>("notifications");
  const [direction, setDirection] = useState<1 | -1>(1);
  const [triggerWidth, setTriggerWidth] = useState(0);
  const [panelHeight, setPanelHeight] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const rootRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const agentRef = useRef<HTMLButtonElement>(null);
  const bellRef = useRef<HTMLButtonElement>(null);
  const tabRefs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});
  const readTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const bell = useAnimationControls();
  const rungFor = useRef(newest ? `${newest.key}:${newest.at}` : null);

  const close = useCallback((restoreFocus = true) => {
    setInteractive(false);
    setOpen(false);
    if (restoreFocus) requestAnimationFrame(() => (tab === "agent" ? agentRef.current ?? bellRef.current : bellRef.current)?.focus({ preventScroll: true }));
  }, [tab]);

  const openOn = (next: Tab) => {
    setInteractive(false);
    setTab(next);
    setOpen(true);
  };

  const selectTab = (next: Tab) => {
    if (next === tab) return;
    setDirection(TABS.indexOf(next) > TABS.indexOf(tab) ? 1 : -1);
    setTab(next);
  };

  // Both sizes follow their content: the capsule's name and badges, the panel's rows.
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
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    const onPointer = (event: PointerEvent) => { if (!rootRef.current?.contains(event.target as Node)) close(false); };
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); close(); } };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    return () => { clearInterval(timer); document.removeEventListener("pointerdown", onPointer, true); document.removeEventListener("keydown", onKey, true); };
  }, [open, close]);

  // The capsule button unmounts while the panel is open, so a keyboard opener would lose focus: hand it to the active tab.
  useEffect(() => {
    if (!interactive) return;
    const active = document.activeElement;
    if (!active || active === document.body) tabRefs.current[tab]?.focus({ preventScroll: true });
    // Only when the panel becomes interactive; later tab switches manage focus themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [interactive]);

  // Toasts share the top-right corner: while the panel is open they make room under it.
  useEffect(() => {
    const push = open && panelHeight ? `${panelHeight - TRIGGER_HEIGHT + 8}px` : "0px";
    document.documentElement.style.setProperty("--titlebar-panel-push", push);
    return () => { document.documentElement.style.setProperty("--titlebar-panel-push", "0px"); };
  }, [open, panelHeight]);

  // Notices count as read once the list has been on screen: the dots stay while it is open and fold away with it.
  const viewingNotices = open && tab === "notifications";
  useEffect(() => {
    if (!viewingNotices) return;
    clearTimeout(readTimer.current);
    return () => { readTimer.current = setTimeout(() => useNoticeCenterStore.getState().markAllRead(), READ_DELAY_MS); };
  }, [viewingNotices]);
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
  const bellLabel = [tc("notification_center.title"), unread ? tc("notification_center.unread", { count: unread }) : null].filter(Boolean).join(" · ");

  // Both segments read the same way: an icon, and a count pill while something awaits a look. The agents' name and
  // connection state live in the tooltip and the panel; on the capsule the glyph's corner dot carries the state.
  const agentInner = (measuring = false) => <>
    <AgentGlyph waiting={waiting} running={running} connected={count > 0} />
    {total > 0 && <CountPill testId={measuring ? undefined : "titlebar-external-unseen"}>{countLabel(total)}</CountPill>}
  </>;
  const bellInner = (measuring = false) => <>
    {measuring ? <Bell className="size-3.5" /> : <motion.span className="flex origin-top" animate={bell}><Bell className="size-3.5" /></motion.span>}
    {unread > 0 && <CountPill tone={unreadError ? "danger" : "primary"} testId={measuring ? undefined : "titlebar-notifications-unread"}>{countLabel(unread)}</CountPill>}
  </>;
  const segmentClass = (badge: boolean, alone = false) => cn(SEGMENT,
    badge ? "gap-1.5 pl-2.5 pr-2" : cn("justify-center", alone ? "min-w-[26px] px-1.5" : "min-w-[30px] px-2"));
  const agentClass = segmentClass(total > 0);
  const bellClass = segmentClass(unread > 0, !present);

  const go = (path: string) => { close(false); navigate(path); };
  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = TABS[(TABS.indexOf(tab) + (event.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
    selectTab(next);
    tabRefs.current[next]?.focus({ preventScroll: true });
  };

  const transition = reduceMotion ? { duration: 0 } : SHELL_SPRING;
  const width = open ? PANEL_WIDTH : triggerWidth || TRIGGER_HEIGHT;
  const height = open ? panelHeight || TRIGGER_HEIGHT : TRIGGER_HEIGHT;
  // While the panel is still growing out of the capsule (or folding back), a view change is a plain swap.
  const switching: SwitchMotion = { dir: direction, shift: reduceMotion ? 0 : TAB_SHIFT, instant: !interactive };

  const tabLabel: Record<Tab, string> = { notifications: tc("notification_center.tab_notifications"), agent: tc("notification_center.tab_agent") };
  const tabAdornment: Record<Tab, React.ReactNode> = {
    notifications: unread > 0 ? <CountPill tone={unreadError ? "danger" : "primary"}>{countLabel(unread)}</CountPill> : null,
    agent: total > 0 ? <CountPill>{countLabel(total)}</CountPill> : null,
  };

  return (
    // The anchor keeps the capsule's place; the shell grows from its top-right corner.
    <div ref={rootRef} className="app-region-no-drag relative isolate" style={{ width: triggerWidth || TRIGGER_HEIGHT, height: TRIGGER_HEIGHT }}
      data-testid="titlebar-external-agent-root" data-open={open || undefined} data-tab={tab}>
      {/* The shell's border is part of its size, so the copy has one too. */}
      <div ref={measureRef} aria-hidden className="pointer-events-none invisible absolute right-0 top-0 flex h-7 w-max items-center border border-transparent text-xs">
        {present && <>
          <span className={agentClass}>{agentInner(true)}</span>
          <span className="h-3.5 w-px shrink-0" />
        </>}
        <span className={bellClass}>{bellInner(true)}</span>
      </div>

      {/* The shell is a no-drag region of its own: the title bar underneath is a drag region, and the panel is far
          bigger than the capsule's anchor, so without this a real mouse hits the bar instead of the tabs. */}
      <motion.div data-testid="titlebar-external-shell"
        className={cn("app-region-no-drag absolute right-0 top-0 overflow-hidden border bg-background/60 backdrop-blur-md transition-colors duration-200",
          open || hovered ? "border-border/80" : "border-border/40")}
        initial={false}
        animate={{ width, height, borderRadius: open ? 16 : 14, boxShadow: open ? OPEN_SHADOW : REST_SHADOW }}
        transition={transition}
        onAnimationComplete={() => { if (open) setInteractive(true); }}
        onHoverStart={() => setHovered(true)} onHoverEnd={() => setHovered(false)}
      >
        {/* The panel's own surface fades in over the glass as it grows. */}
        <motion.div aria-hidden className="pointer-events-none absolute inset-0 bg-popover" initial={false}
          animate={{ opacity: open ? 0.96 : 0 }} transition={reduceMotion ? { duration: 0 } : open ? { duration: 0.24, ease: CONTENT_EASE } : { duration: 0.3, ease: LEAVE_EASE }} />

        <AnimatePresence initial={false}>
          {!open && (
            <motion.div key="trigger" className="group/capsule absolute right-0 top-0 flex h-[26px] items-center"
              initial={reduceMotion ? false : { opacity: 0, ...TRIGGER_OFFSET }}
              animate={{ opacity: 1, x: 0, y: 0, transition: reduceMotion ? { duration: 0 } : { duration: 0.2, delay: 0.06, ease: CONTENT_EASE } }}
              exit={{ opacity: 0, ...TRIGGER_OFFSET, transition: reduceMotion ? { duration: 0 } : { duration: 0.12, ease: CONTENT_EASE } }}>
              {present && <>
                <motion.button ref={agentRef} type="button" aria-label={agentLabel} title={agentLabel}
                  aria-expanded={false} aria-haspopup="dialog" data-testid="titlebar-external-agent"
                  data-state={waiting ? "waiting" : running ? "running" : count ? "connected" : "idle"}
                  className={agentClass} onPointerDown={(event) => event.preventDefault()}
                  onClick={() => openOn("agent")} whileTap={reduceMotion ? undefined : { scale: 0.96 }}>
                  {agentInner()}
                </motion.button>
                {/* The hover tint fills a segment right up to the divider, so the divider steps aside while the capsule is hovered or focused. */}
                <span aria-hidden data-testid="titlebar-capsule-divider"
                  className="h-3.5 w-px shrink-0 bg-border transition-opacity duration-150 group-hover/capsule:opacity-0 group-has-[:focus-visible]/capsule:opacity-0" />
              </>}
              <motion.button ref={bellRef} type="button" aria-label={bellLabel} title={bellLabel}
                aria-expanded={false} aria-haspopup="dialog" data-testid="titlebar-notifications"
                data-unread={unread || undefined}
                className={bellClass} onPointerDown={(event) => event.preventDefault()}
                onClick={() => openOn("notifications")} whileTap={reduceMotion ? undefined : { scale: 0.96 }}>
                {bellInner()}
              </motion.button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Always mounted so its height is known before the first open; hidden from input until the shell has grown. */}
        {/* Only the open panel is a dialog: a closed one counted as open would block page drops and Escape. */}
        <motion.div ref={panelRef} role={open ? "dialog" : undefined} aria-modal={open ? false : undefined}
          aria-label={open ? tc("notification_center.title") : undefined} data-testid="titlebar-external-panel"
          className="absolute right-0 top-0 text-[13px]" style={{ width: PANEL_WIDTH - 2 }}
          initial={false}
          animate={{ opacity: open ? 1 : 0, x: open ? 0 : PANEL_OFFSET.x, y: open ? 0 : PANEL_OFFSET.y }}
          transition={reduceMotion ? { duration: 0 } : open ? { duration: 0.22, delay: 0.04, ease: CONTENT_EASE } : { duration: 0.18, ease: LEAVE_EASE }}
          inert={!interactive || undefined} aria-hidden={!open || undefined}>
          <div className="flex items-center gap-1.5 border-b p-2">
            <div role="tablist" aria-label={tc("notification_center.title")} onKeyDown={onTabKeyDown}
              className="relative grid min-w-0 flex-1 grid-cols-2 rounded-smooth-md bg-muted/60 p-0.5 dark:bg-background/50">
              <motion.span aria-hidden initial={false}
                className="absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-smooth-[calc(var(--radius-md)-2px)] bg-background shadow-sm ring-1 ring-border/50 dark:bg-muted dark:ring-white/5"
                animate={{ x: TABS.indexOf(tab) * 100 + "%" }} transition={transition} />
              {TABS.map((item) => (
                <button key={item} ref={(element) => { tabRefs.current[item] = element; }} type="button" role="tab" id={`notification-center-tab-${item}`}
                  aria-selected={tab === item} aria-controls="notification-center-view" tabIndex={tab === item ? 0 : -1}
                  data-testid={`notification-center-tab-${item}`}
                  className={cn("relative z-10 flex h-7 min-w-0 items-center justify-center gap-1.5 rounded-smooth-[calc(var(--radius-md)-2px)] px-1.5 text-[12.5px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                    tab === item ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}
                  onClick={() => selectTab(item)}>
                  {item === "notifications" ? <Bell className="size-3.5 shrink-0" /> : <AgentGlyph waiting={waiting} running={running} connected={count > 0} />}
                  <span className="min-w-0 truncate">{tabLabel[item]}</span>
                  {tabAdornment[item]}
                </button>
              ))}
            </div>
            <Button type="button" variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground hover:text-foreground" aria-label={tc("notification_center.close")}
              data-testid="titlebar-external-close" onClick={() => close()}><X /></Button>
          </div>

          <div className="relative">
            <AnimatePresence mode="popLayout" initial={false} custom={switching}>
              <motion.div key={tab} custom={switching} variants={tabVariants} id="notification-center-view" role="tabpanel" aria-labelledby={`notification-center-tab-${tab}`}
                initial={switching.instant ? false : "enter"} animate="center" exit="exit">
                {tab === "notifications" ? <NoticesView now={now} /> : <AgentView now={now} onGo={go} />}
              </motion.div>
            </AnimatePresence>
          </div>
        </motion.div>
      </motion.div>
    </div>
  );
}
