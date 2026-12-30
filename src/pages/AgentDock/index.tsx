import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { smoothCorners } from "@qiuyedx/smooth-corners";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { useShallow } from "zustand/react/shallow";
import { motion, AnimatePresence, useAnimate, useMotionValue, useTransform } from "motion/react";
import { AlertTriangle, ArrowDown, ChevronDown, Maximize2, Minus, Pin, Settings, SquarePen } from "lucide-react";
import useAgentStore from "@/store/agent/useAgentStore";
import useModelStore from "@/store/useModelStore";
import { abortCurrentStream, handleUserMessage, submitUserMessage } from "@/agent/orchestrator";
import { isAgentProfileApiFormatSupported } from "@/agent/api-format-capability";
import { settingPath } from "@/pages/Setting/settingNavigation";
import { pageTitleKey, usePageContextStore } from "@/agent/page-context";
import { setAgentNavigator } from "@/agent/navigation-tools";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SmoothCorners } from "@/components/qiuye-ui/smooth-corners";
import { useFileDropInput, useInputHistory, useSessionDraft } from "../HomeAgent/composer";
import { InputHistoryHint } from "../HomeAgent/components/InputHistoryHint";
import { ComposerSendControls, composerSubmitKey, MessageQueue } from "../HomeAgent/components/MessageQueue";
import { Textarea } from "@/components/ui/textarea";
import { MorphTooltip } from "@/components/qiuye-ui/morph-tooltip";
import { cn } from "@/lib/utils";
import { CapsuleModeSelector, ConversationFeed, useAgentWidgetContexts } from "../HomeAgent/conversation";
import { dockClipPath, hasUnreadReply, isDockRoute } from "./dock-state";
import { travel } from "./travel";
import { clampDockOffset, DOCK_EDGE, DOCK_PANEL_BOTTOM, dockPanelRect, homeColumnTarget, readHomeColumn, type DockOffset, type DockRect, type Viewport } from "./handoff";
import { newSession } from "@/agent/session-persistence";
import { onSessionDraftFilled } from "@/agent/session-drafts";
import { templatesForRoute } from "@/agent/prompt-templates";
import { openPromptTemplate, TemplateMenuButton, TemplateRow } from "../HomeAgent/components/PromptTemplates";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SessionList, sessionDisplayTitle, useOtherSessionsActivity } from "../HomeAgent/components/SessionList";
import { SessionSearch } from "../HomeAgent/SessionSidebar";
import { predictHomeContentShift } from "../HomeAgent/home-layout";
import AgentOrb, { type OrbState } from "@/components/agent-orb/AgentOrb";
import "./AgentDock.css";

const PIN_KEY = "fusionkit-agent-dock-pinned";
const readPinned = () => { try { return localStorage.getItem(PIN_KEY) === "1"; } catch { return false; } };
const OFFSET_KEY = "fusionkit-agent-dock-offset";
const readOffset = (): DockOffset => {
  try {
    const stored = JSON.parse(localStorage.getItem(OFFSET_KEY) ?? "null");
    if (Number.isFinite(stored?.x) && Number.isFinite(stored?.y)) return { x: stored.x, y: stored.y };
  } catch { /* the panel then opens in its default place */ }
  return { x: 0, y: 0 };
};
/** Presses on the header's controls are not drags. */
const HEADER_CONTROLS = "button, a, input, textarea, [role=button]";
const EDGE = DOCK_EDGE;

const SPRING = { type: "spring" as const, duration: 0.42, bounce: 0 };
// Smooth corners for the panel; set directly because the panel is a motion element.
const PANEL_CORNERS = smoothCorners(20, 0.72) as CSSProperties;
/** The flight between the home page's conversation column and the panel. */
const HANDOFF = { type: "spring" as const, duration: 0.52, bounce: 0 };
const readViewport = (): Viewport => ({ width: window.innerWidth, height: window.innerHeight });
const CONTENT_EASE = [0.23, 1, 0.32, 1] as const;
/** Closed, the panel moves down so the circle it shrinks to lands on the launcher. */
const CLOSED_PLACE: DockOffset = { x: 0, y: DOCK_PANEL_BOTTOM - EDGE };
const shiftRect = (rect: DockRect, by: DockOffset): DockRect => ({ ...rect, left: rect.left - by.x, top: rect.top - by.y });
/**
 * Opening and minimizing carry the panel with momentum: it reaches its place in about TRAVEL seconds,
 * runs on along the way it came by a few pixels and springs back. Landing on the launcher overshoots a little
 * more than opening, where the whole panel moves; both stay inside the launcher's edge gap.
 */
const TRAVEL = 0.4;
const OPEN_OVERSHOOT = 6;
const CLOSE_OVERSHOOT = 8;

function DockIconButton({ label, onClick, disabled, children, testId, className, pressed }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode; testId?: string; className?: string; pressed?: boolean }) {
  return <MorphTooltip content={label}>
    <Button type="button" variant="ghost" size="icon-sm" aria-label={label} aria-pressed={pressed} data-testid={testId} disabled={disabled} onClick={onClick}
      className={cn("size-7 rounded-smooth-md text-muted-foreground hover:text-foreground", className)}>{children}</Button>
  </MorphTooltip>;
}

/**
 * The assistant on every page but the home page: a launcher at the bottom left,
 * mirroring the theme switch, turns into a non-modal panel with the same
 * conversation as the home page, and the panel's minimize button turns it back
 * into the launcher. The panel can be dragged by its header and tells the agent
 * which page the user is on.
 *
 * Leaving the home page with a conversation hands it over: the panel's frame
 * flies from the home conversation column to its place, and back when the user
 * returns home.
 */
export default function AgentDock() {
  const location = useLocation();
  const navigate = useNavigate();
  const visible = isDockRoute(location.pathname);
  useEffect(() => { usePageContextStore.getState().setPathname(location.pathname); }, [location.pathname]);
  // The dock is mounted on every page, so it lends the router to the agent's open_app_page tool.
  useEffect(() => { setAgentNavigator((to) => navigate(to)); return () => setAgentNavigator(null); }, [navigate]);
  // Read during the render that leaves home: the home page is still on screen while the route exits.
  const previous = useRef(location.pathname);
  const arrival = useRef<DockRect | null>(null);
  const serial = useRef(0);
  if (previous.current !== location.pathname) {
    arrival.current = previous.current === "/" && visible ? readHomeColumn() : null;
    // Each handover mounts a fresh surface, even if the previous one is still finishing its exit.
    if (previous.current === "/") serial.current++;
    previous.current = location.pathname;
  }
  return <AnimatePresence>{visible && <DockSurface key={`dock-${serial.current}`} arrival={arrival.current} />}</AnimatePresence>;
}

function DockSurface({ arrival }: { arrival: DockRect | null }) {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const reduceMotion = useReducedMotionPreference();
  // A handed-over conversation arrives open; otherwise the panel starts closed.
  const [open, setOpen] = useState(!!arrival);
  // Hidden after the closing animation, so that a closed panel is neither a layer nor focusable.
  const [hidden, setHidden] = useState(!arrival);
  const [arriving, setArriving] = useState(!!arrival && !reduceMotion);
  const [viewport, setViewport] = useState(readViewport);
  useEffect(() => {
    const resize = () => setViewport(readViewport());
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const rest = dockPanelRect(viewport);
  const returningHome = open && !reduceMotion;
  // Where the user dragged the panel. It is clamped to the window where it is used, so the place comes
  // back when a window that was made smaller grows again.
  const preferred = useRef(readOffset());
  const dragRef = useRef<{ pointer: number; startX: number; startY: number; from: DockOffset } | null>(null);
  const place = open || reduceMotion ? clampDockOffset(preferred.current, viewport) : CLOSED_PLACE;
  const x = useMotionValue(place.x);
  const y = useMotionValue(place.y);
  // Stops the current move and gives its velocity, which a move that interrupts it carries on.
  const stopTravel = useRef<(() => DockOffset) | null>(null);
  const moveTo = useCallback((target: DockOffset, animated: boolean, overshoot = 0) => {
    const velocity = stopTravel.current?.();
    stopTravel.current = null;
    if (!animated) { x.jump(target.x); y.jump(target.y); return; }
    stopTravel.current = travel(x, y, target, { duration: TRAVEL, overshoot, velocity });
  }, [x, y]);
  useEffect(() => () => { stopTravel.current?.(); }, []);
  // Opening flies the launcher's circle to the panel's place while it grows; minimizing flies it back.
  // Other moves (a resized window) only follow without the overshoot.
  const movedOpen = useRef(open);
  useEffect(() => {
    const toggled = movedOpen.current !== open;
    movedOpen.current = open;
    if (!dragRef.current) moveTo(place, !reduceMotion, toggled ? (open ? OPEN_OVERSHOOT : CLOSE_OVERSHOOT) : 0);
  }, [open, place.x, place.y, reduceMotion, moveTo]);
  // The launcher rides with the panel's circle, so that it leaves with the growing panel and lands with the
  // shrinking one, momentum included; at rest it is where the closed panel's circle is.
  const launcherX = useTransform(x, (value) => value - CLOSED_PLACE.x);
  const launcherY = useTransform(y, (value) => value - CLOSED_PLACE.y);
  const savePlace = (next: DockOffset) => {
    preferred.current = next;
    try { localStorage.setItem(OFFSET_KEY, JSON.stringify(next)); } catch { /* the place then lasts while the panel is mounted */ }
  };
  const onHeaderPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !open || arriving || (event.target as Element).closest(HEADER_CONTROLS)) return;
    // No text selection or focus change while dragging.
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    stopTravel.current?.(); stopTravel.current = null;
    dragRef.current = { pointer: event.pointerId, startX: event.clientX, startY: event.clientY, from: { x: x.get(), y: y.get() } };
  };
  const onHeaderPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    const next = clampDockOffset({ x: drag.from.x + event.clientX - drag.startX, y: drag.from.y + event.clientY - drag.startY }, readViewport());
    x.set(next.x); y.set(next.y);
  };
  const onHeaderPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    dragRef.current = null;
    if (x.get() !== drag.from.x || y.get() !== drag.from.y) savePlace({ x: x.get(), y: y.get() });
  };
  // A double click on the header brings the panel back to where it rests by default.
  const onHeaderDoubleClick = (event: ReactMouseEvent<HTMLElement>) => {
    if (!open || arriving || (event.target as Element).closest(HEADER_CONTROLS)) return;
    savePlace({ x: 0, y: 0 });
    moveTo({ x: 0, y: 0 }, !reduceMotion, OPEN_OVERSHOOT);
  };
  const launcherRef = useRef<HTMLButtonElement>(null);
  const [launcherTip, setLauncherTip] = useState(false);
  // Focus returned to the launcher by closing the panel is not a request for its tooltip;
  // hovering it again or reaching it with Tab still shows the tooltip.
  const quietLauncherFocus = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [showLatest, setShowLatest] = useState(false);
  const [size, setSize] = useState({ width: 400, height: 620 });
  // Each session keeps its own draft across closing the panel, page changes and switching sessions.
  const activeSessionId = useAgentStore((state) => state.activeSessionId);
  const [input, setInput] = useSessionDraft(activeSessionId);
  const draftOwner = useRef(activeSessionId);
  // A template filled in from this panel puts its prompt here.
  useEffect(() => onSessionDraftFilled((sessionId) => {
    requestAnimationFrame(() => {
      if (sessionId === useAgentStore.getState().activeSessionId) inputRef.current?.focus({ preventScroll: true });
    });
  }), []);
  // Pinned, the panel stays open while the user works in the page (for example selecting cues to ask about).
  const [pinned, setPinned] = useState(readPinned);
  const togglePinned = () => setPinned((current) => {
    try { localStorage.setItem(PIN_KEY, current ? "0" : "1"); } catch { /* the choice then lasts for this session */ }
    return !current;
  });
  // A pointer press elsewhere on the page closes the panel so it does not keep covering it. Presses in
  // its own layers (menus, tooltips), in dialogs (such as a revision preview the agent opened) and on
  // the launcher do not; focus stays where the user pressed.
  useEffect(() => {
    if (!open || arriving || pinned) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || panelRef.current?.contains(target) || launcherRef.current?.contains(target)) return;
      // Portalled layers (the execution mode list, menus, dialogs, toasts) live outside the app root.
      if (!document.getElementById("root")?.contains(target)) return;
      // While one of the panel's own popups is open, a press elsewhere only dismisses that popup.
      if (panelRef.current?.querySelector('[role="combobox"][aria-expanded="true"], [aria-haspopup][aria-expanded="true"]')) return;
      if (target.closest('[data-radix-popper-content-wrapper], [role="dialog"], [role="alertdialog"], [data-slot$="-overlay"], [data-sonner-toast]')) return;
      closePanel(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
    // closePanel only uses state setters and refs.
  }, [open, arriving, pinned]);

  const [launcherHover, setLauncherHover] = useState(false);
  const { session, isStreaming, executionMode, setExecutionMode, pendingExecution, pendingNameTranslationPlan } = useAgentStore(useShallow((state) => ({
    session: state.session, isStreaming: state.isStreaming, executionMode: state.executionMode, setExecutionMode: state.setExecutionMode,
    pendingExecution: state.pendingExecution, pendingNameTranslationPlan: state.pendingNameTranslationPlan,
  })));
  const sessionTitle = useAgentStore((state) => state.catalog[state.activeSessionId]);
  const otherActivity = useOtherSessionsActivity();
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switcherQuery, setSwitcherQuery] = useState("");
  const { messages } = session;
  const widgetContexts = useAgentWidgetContexts(session.id, pendingExecution, pendingNameTranslationPlan, navigate);

  const agentProfile = useModelStore((state) => state.getAgentProfile());
  const configured = !!agentProfile?.apiKey?.trim() && isAgentProfileApiFormatSupported(agentProfile);
  const [configNotice, animateNotice] = useAnimate<HTMLDivElement>();

  // Page awareness: the registered page or the known route name, plus what it shows.
  const page = usePageContextStore((state) => [...state.pages].reverse().find((item) => item.route === state.pathname));
  const titleKey = pageTitleKey(location.pathname, page);
  const pageName = titleKey ? t(titleKey) : undefined;
  const pageLabel = [pageName, page?.subject].filter(Boolean).join(" · ");

  // Unread replies while closed; another session starts from what it already has.
  const seen = useRef(messages.length);
  const seenSession = useRef(session.id);
  if (seenSession.current !== session.id) { seenSession.current = session.id; seen.current = messages.length; }
  if (open) seen.current = messages.length;
  const unread = !open && hasUnreadReply(messages, Math.min(seen.current, messages.length));
  useEffect(() => { if (seen.current > messages.length) seen.current = messages.length; }, [messages.length]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const measure = () => setSize({ width: panel.offsetWidth, height: panel.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);

  const scrollToEnd = useCallback((behavior: ScrollBehavior = "auto") => {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTo({ top: element.scrollHeight, behavior });
    atBottom.current = true; setShowLatest(false);
  }, []);
  // Follow new content while the reader is at the bottom; keep their place otherwise.
  useLayoutEffect(() => { if (atBottom.current) scrollToEnd(); }, [messages.length, isStreaming, pendingExecution, open, scrollToEnd]);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const follow = new ResizeObserver(() => { if (atBottom.current) element.scrollTop = element.scrollHeight; });
    if (element.firstElementChild) follow.observe(element.firstElementChild);
    return () => follow.disconnect();
  }, []);
  const onScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight <= 8;
    setShowLatest(!atBottom.current);
  };

  useLayoutEffect(() => {
    const element = inputRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [input, open]);

  const openPanel = () => { setHidden(false); setOpen(true); requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true })); };
  const closePanel = (restoreFocus = true) => {
    setOpen(false);
    setLauncherTip(false);
    // The launcher is inert while the panel is open, so it takes focus once the closed state renders.
    if (restoreFocus) { quietLauncherFocus.current = true; requestAnimationFrame(() => launcherRef.current?.focus({ preventScroll: true })); }
  };
  // Up/Down recall sent messages and dropped files add their paths, as on the home page.
  const { remember: rememberInput, onHistoryKey, historyPosition } = useInputHistory(input, setInput, inputRef);
  const { isDragOver, dropHandlers } = useFileDropInput(setInput, inputRef);
  // While a reply runs the message waits in the session's queue; now stops the reply and sends it next.
  const send = (now = false) => {
    const text = input.trim();
    if (!text || useAgentStore.getState().activeSessionId !== activeSessionId) return;
    if (!configured) {
      if (configNotice.current) void animateNotice(configNotice.current,
        reduceMotion ? { opacity: [1, 0.5, 1] } : { x: [0, -4, 3, -2, 0] }, { duration: 0.32, ease: "easeOut" });
      return;
    }
    if (submitUserMessage(text, { now, sessionId: activeSessionId }) === "ignored") return;
    rememberInput(text);
    setInput("");
    atBottom.current = true;
  };
  const onInputKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    const submit = composerSubmitKey(event);
    if (submit) { event.preventDefault(); send(submit === "now"); return; }
    onHistoryKey(event);
  };
  const editQueuedMessage = (text: string) => {
    setInput((current) => current.trim() ? `${text}\n${current}` : text);
    requestAnimationFrame(() => inputRef.current?.focus());
  };
  // Asks the agent right away; the draft in the composer stays as it is.
  const checkProgress = () => {
    if (isStreaming || !configured) return;
    atBottom.current = true;
    void handleUserMessage(t("home:plan_check_prompt"));
  };
  const onPanelKey = (event: KeyboardEvent<HTMLDivElement>) => {
    // Inner layers (selects, tooltips) handle their own Escape first.
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
    event.preventDefault(); event.stopPropagation();
    closePanel();
  };
  // Nothing is lost: the conversation stays in the session list.
  const onNewSession = () => {
    newSession();
    setSwitcherOpen(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  };
  // Another session on screen: its own draft, its latest messages in view.
  useEffect(() => {
    if (draftOwner.current === activeSessionId) return;
    draftOwner.current = activeSessionId;
    requestAnimationFrame(() => scrollToEnd());
  }, [activeSessionId, scrollToEnd]);
  // Like the home page: when a reply finishes, the open panel is ready for the next message.
  const wasStreaming = useRef(isStreaming);
  useEffect(() => {
    const finished = wasStreaming.current && !isStreaming;
    wasStreaming.current = isStreaming;
    const focus = document.activeElement;
    if (finished && open && !arriving && (!focus || focus === document.body || panelRef.current?.contains(focus))) inputRef.current?.focus({ preventScroll: true });
  }, [isStreaming, open, arriving]);
  const suggestions = page?.suggestions ?? [];
  const pageTemplates = templatesForRoute(location.pathname);
  // The orb shows what the agent is doing: thinking, writing a reply, or (under the pointer) listening.
  const orbState: OrbState = session.status === "thinking" && isStreaming ? "think" : isStreaming ? "answer" : launcherHover ? "listen" : "idle";
  const canSend = !!input.trim() && configured;

  return <>
    <motion.div className="agent-dock-shadow fixed z-[45]" data-hidden={hidden || undefined} data-testid="agent-dock-frame"
      // The frame stays at the default place and the panel inside it carries the drag, so a handover
      // starts and ends at the home column wherever the panel was dragged.
      initial={arrival && !reduceMotion ? shiftRect(arrival, place) : false}
      animate={rest}
      transition={arriving ? HANDOFF : { duration: 0 }}
      exit={returningHome ? { ...shiftRect(homeColumnTarget(viewport, predictHomeContentShift(viewport.width)), place), transition: HANDOFF } : undefined}
      onAnimationComplete={() => {
        if (!arriving) return;
        setArriving(false);
        // The conversation has landed: the composer is ready, also while a reply streams (messages then queue).
        requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
      }}>
      <motion.div ref={panelRef} id="agent-dock-panel" data-testid="agent-dock-panel" data-open={open || undefined}
        role={open ? "dialog" : undefined} aria-modal={open ? false : undefined} aria-label={open ? t("home:dock.panel_label") : undefined}
        aria-hidden={!open} inert={!open || arriving} data-arriving={arriving || undefined}
        onKeyDown={onPanelKey}
        className="agent-dock-panel smooth-corners flex h-full w-full flex-col overflow-hidden border bg-background"
        style={{ ...PANEL_CORNERS, x, y }}
        initial={arrival ? { opacity: 0 } : false}
        // A hidden panel leaves without an exit animation, which could never be seen or finish.
        exit={hidden ? undefined : { opacity: 0, transition: returningHome ? { duration: 0.22, delay: 0.24 } : { duration: 0.15 } }}
        animate={reduceMotion
          ? { opacity: open ? 1 : 0, clipPath: dockClipPath(true, size) }
          : { opacity: open ? 1 : 0, clipPath: dockClipPath(open, size) }}
        transition={reduceMotion ? { duration: 0.16 } : {
          ...SPRING,
          // Minimizing, the launcher fades in over the shrinking circle first and the panel fades out under
          // it afterwards, so the two never show through each other.
          opacity: open ? { duration: 0.12 } : { duration: 0.1, delay: 0.28 },
        }}
        onAnimationComplete={() => { if (!open) setHidden(true); }}
      >
        <motion.div className="flex min-h-0 flex-1 flex-col" initial={arrival ? { opacity: 0 } : false}
          animate={{ opacity: open ? 1 : 0 }}
          // A handover fades through: the opaque frame covers the home column before the conversation
          // appears in it, and on the way back the conversation leaves before the frame dissolves, so it
          // never doubles with the home page's copy at a slightly different offset.
          exit={hidden ? undefined : { opacity: 0, transition: returningHome ? { duration: 0.14, delay: 0.14 } : { duration: 0.12 } }}
          transition={reduceMotion ? { duration: arrival ? 0.2 : 0 } : { duration: open ? (arriving ? 0.16 : 0.22) : 0.12, delay: open ? (arriving ? 0.1 : 0.08) : 0, ease: CONTENT_EASE }}>
          <header className="relative z-10 flex shrink-0 cursor-grab touch-none items-center gap-2 border-b bg-background px-3 py-2 select-none active:cursor-grabbing"
            data-testid="agent-dock-header" onPointerDown={onHeaderPointerDown} onPointerMove={onHeaderPointerMove}
            onPointerUp={onHeaderPointerUp} onLostPointerCapture={onHeaderPointerUp} onDoubleClick={onHeaderDoubleClick}>
            <AgentOrb size={20} fill={0.86} halo={false} state={isStreaming ? orbState : "idle"} paused={!open} className="-my-0.5 shrink-0" testId="agent-dock-header-orb" />
            <div className="min-w-0 flex-1">
              {/* The title is the session: it opens the list of conversations to switch to. */}
              <Popover open={switcherOpen} onOpenChange={(next) => { setSwitcherOpen(next); if (!next) setSwitcherQuery(""); }}>
                <PopoverTrigger asChild>
                  <button type="button" data-testid="agent-dock-switcher" aria-label={t("home:sessions_switcher")}
                    className="-mx-1 flex max-w-full min-w-0 items-center gap-1 rounded-smooth-sm px-1 text-left text-[13px] font-medium leading-5 outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=open]:bg-accent/60">
                    <span className="min-w-0 truncate" data-testid="agent-dock-session-title">
                      {sessionTitle ? sessionDisplayTitle(sessionTitle, t("home:sessions_untitled")) : t("home:sessions_new")}
                    </span>
                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    {otherActivity && <span aria-hidden data-testid="agent-dock-switcher-dot"
                      className={cn("size-1.5 shrink-0 rounded-full", otherActivity === "running" ? "bg-muted-foreground animate-pulse motion-reduce:animate-none" : "bg-primary")} />}
                  </button>
                </PopoverTrigger>
                <PopoverContent align="start" sideOffset={8} className="w-72 p-0" data-testid="agent-dock-switcher-panel"
                  onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement).querySelector("input")?.focus(); }}>
                  <div className="flex flex-col gap-1 p-2">
                    <SessionSearch value={switcherQuery} onChange={setSwitcherQuery} testId="agent-dock-switcher-search" />
                    <button type="button" onClick={onNewSession} data-testid="agent-dock-switcher-new"
                      className="flex h-[30px] items-center gap-2 rounded-smooth-[10px] px-2.5 text-left text-[13px] text-foreground/80 outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
                      <SquarePen className="size-3.5 text-muted-foreground" aria-hidden="true" />{t("home:sessions_new")}
                    </button>
                  </div>
                  <ScrollArea className="max-h-[300px] border-t" viewportProps={{ className: "max-h-[300px] [&>div]:!block" }}>
                    <SessionList variant="compact" className="p-2" query={switcherQuery}
                      onPicked={() => { setSwitcherOpen(false); requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true })); }} />
                  </ScrollArea>
                </PopoverContent>
              </Popover>
              {pageLabel && <div className="truncate text-[11px] leading-4 text-muted-foreground" title={pageLabel} data-testid="agent-dock-page">{pageLabel}</div>}
            </div>
            <DockIconButton label={t(pinned ? "home:dock.unpin" : "home:dock.pin")} testId="agent-dock-pin" pressed={pinned} onClick={togglePinned}
              className={pinned ? "bg-accent text-foreground" : undefined}><Pin className={cn("size-3.5", pinned && "fill-current")} /></DockIconButton>
            <DockIconButton label={t("home:dock.open_home")} testId="agent-dock-open-home" onClick={() => navigate("/")}><Maximize2 className="size-3.5" /></DockIconButton>
            <DockIconButton label={t("home:new_conversation")} testId="agent-dock-reset" disabled={!messages.length && !isStreaming} onClick={onNewSession}><SquarePen className="size-3.5" /></DockIconButton>
            <DockIconButton label={t("home:dock.minimize")} testId="agent-dock-minimize" onClick={() => closePanel()}><Minus className="size-4" /></DockIconButton>
          </header>

          <div className="relative min-h-0 flex-1">
            {/* Radix lays its content wrapper out as a table, which would let long lines widen the panel. */}
            <ScrollArea className="agent-dock-scroll h-full" viewportRef={scrollRef}
              viewportProps={{ onScroll, className: "overscroll-contain [&>div]:!block", ...{ "data-testid": "agent-dock-messages" } }}>
              <div className="space-y-4 p-3">
                {!messages.length && !isStreaming && <div className="flex flex-col items-center gap-3 px-2 pt-6 pb-2 text-center" data-testid="agent-dock-empty">
                  <div className="text-sm font-medium">{t("home:dock.empty_title")}</div>
                  <p className="text-xs leading-5 text-muted-foreground">{pageName ? t("home:dock.empty_hint_page", { page: pageName }) : t("home:dock.empty_hint")}</p>
                  {pageTemplates.length > 0 && <div className="w-full pt-1 text-left" data-testid="agent-dock-templates">
                    {pageTemplates.map((template) => <TemplateRow key={template.id} template={template} testId="agent-dock-template" onPick={() => openPromptTemplate(template.id)} />)}
                  </div>}
                  {suggestions.length > 0 && <div className="flex flex-wrap justify-center gap-1.5 pt-1">
                    {suggestions.map((item) => <Button key={item.labelKey} type="button" variant="ghost" size="sm" data-testid="agent-dock-suggestion"
                      className="h-7 rounded-full bg-muted/60 px-3 text-xs text-foreground/70 hover:bg-muted hover:text-foreground"
                      onClick={() => { setInput(t(item.promptKey)); requestAnimationFrame(() => inputRef.current?.focus()); }}>
                      {t(item.labelKey)}
                    </Button>)}
                  </div>}
                </div>}
                <ConversationFeed contexts={widgetContexts} onCheckProgress={checkProgress} canCheckProgress={configured} />
              </div>
            </ScrollArea>
            <AnimatePresence>
              {showLatest && <motion.div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center"
                initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }} transition={{ duration: 0.16 }}>
                <Button type="button" variant="outline" size="icon" aria-label={t("home:scroll_to_bottom")} onClick={() => scrollToEnd("smooth")}
                  className="pointer-events-auto size-8 rounded-full bg-background/80 backdrop-blur-[5px]"><ArrowDown className="size-4" /></Button>
              </motion.div>}
            </AnimatePresence>
          </div>

          <div className="relative z-10 shrink-0 border-t bg-background p-3">
            {!configured && <div ref={configNotice} id="dock-agent-setup" role="status" className="mb-2 flex flex-wrap items-center gap-2 rounded-smooth-lg border border-amber-500/30 bg-amber-500/5 px-2.5 py-2" data-testid="agent-dock-not-configured">
              <AlertTriangle className="size-3.5 shrink-0 text-amber-500" />
              <span className="min-w-0 flex-1 basis-40 text-xs leading-5 text-amber-700 dark:text-amber-400 [overflow-wrap:anywhere]">
                {agentProfile?.apiKey?.trim() ? t("home:agent_api_format_unsupported", { format: agentProfile.apiFormat }) : t("home:agent_not_configured")}
              </span>
              <Button type="button" variant="outline" size="sm" className="h-7 shrink-0 gap-1 rounded-full px-2 text-xs" onClick={() => navigate(settingPath("model"))}><Settings className="size-3" />{t("home:go_settings")}</Button>
            </div>}
            <MessageQueue onEdit={editQueuedMessage} />
            {/* Concentric corners: the controls sit 6px inside the composer, so their radius is 16 - 6. */}
            <SmoothCorners radius={16} smoothing={0.72} {...dropHandlers} data-testid="agent-dock-composer" data-drag-over={isDragOver || undefined}
              className={cn("relative border bg-background p-1.5 transition-colors focus-within:border-ring/50",
                isDragOver && "border-primary/40 bg-primary/5")}>
              {isDragOver && <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center text-xs font-medium text-primary">{t("home:drop_files_hint")}</div>}
              <Textarea ref={inputRef} rows={1} data-testid="agent-dock-input" aria-label={t("home:agent_input_label")} placeholder={t(isStreaming ? "home:agent_input_placeholder_busy" : "home:agent_input_placeholder")}
                aria-describedby={!configured ? "dock-agent-setup" : undefined}
                value={input} onChange={(event) => setInput(event.target.value)} onKeyDown={onInputKey}
                className="agent-dock-input max-h-32 min-h-0 resize-none overflow-y-auto rounded-none border-0 bg-transparent px-2 pt-1.5 pb-1 text-sm shadow-none focus-visible:border-transparent focus-visible:ring-0 dark:bg-transparent" />
              <div className={cn("flex items-center justify-between gap-2 pt-1.5", isDragOver && "opacity-0")}>
                <div className="flex min-w-0 items-center gap-1">
                  <CapsuleModeSelector value={executionMode} onChange={setExecutionMode} disabled={isStreaming} radius={10} />
                  <TemplateMenuButton compact align="start" className="size-8 rounded-smooth-[10px] px-0" />
                </div>
                {/* In the panel the hint sits in the control row; above the composer it would cross the divider. */}
                <InputHistoryHint position={historyPosition} className="static mb-0 ml-auto shadow-none" />
                <ComposerSendControls busy={isStreaming} hasDraft={!!input.trim()} canSend={canSend} onSend={send} onStop={abortCurrentStream}
                  testId="agent-dock-send" radius={10} />
              </div>
            </SmoothCorners>
          </div>
        </motion.div>
      </motion.div>
    </motion.div>

    {/* The open panel takes the launcher's place: the launcher hides as the panel grows out of it and returns as the panel shrinks into it. */}
    <motion.div className={cn("fixed z-[46]", open && "pointer-events-none")} inert={open}
      style={reduceMotion ? { left: EDGE, bottom: EDGE } : { left: EDGE, bottom: EDGE, x: launcherX, y: launcherY }}
      initial={{ opacity: 0 }} animate={{ opacity: open ? 0 : 1 }} exit={{ opacity: 0 }}
      transition={open || reduceMotion ? { duration: open ? 0.1 : 0.16 } : { duration: 0.1, delay: 0.2 }}>
      <MorphTooltip side="right" open={launcherTip} onOpenChange={(next) => { if (!next || !quietLauncherFocus.current) setLauncherTip(next); }}
        content={`${t("home:dock.open")}${open ? "" : isStreaming ? ` · ${t("home:dock.working")}` : unread ? ` · ${t("home:dock.unread")}` : ""}`}>
        <button ref={launcherRef} type="button" data-testid="agent-dock-launcher" data-state={orbState}
          aria-label={t("home:dock.open")} aria-expanded={open} aria-controls="agent-dock-panel"
          onClick={openPanel}
          onPointerEnter={() => { quietLauncherFocus.current = false; setLauncherHover(true); }} onPointerLeave={() => setLauncherHover(false)}
          onBlur={() => { quietLauncherFocus.current = false; }}
          className="agent-dock-launcher relative block size-9 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
          {/* The orb's glow reaches past the button; the button keeps the theme switch's 36px footprint. */}
          <AgentOrb size={60} fill={0.5} state={orbState} paused={open} className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2" testId="agent-dock-orb" />
          {unread && !isStreaming && <span className="agent-dock-unread" data-testid="agent-dock-unread" aria-hidden="true" />}
        </button>
      </MorphTooltip>
      <span className="sr-only" role="status" aria-live="polite">{!open && unread ? t("home:dock.unread") : ""}</span>
    </motion.div>
  </>;
}
