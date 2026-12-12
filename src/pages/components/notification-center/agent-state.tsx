import { Bot } from "lucide-react";
import { useReducedMotion } from "motion/react";
import { useExternalAgentStore } from "@/agent/external/store";
import { useExternalConfirmationsStore } from "@/agent/external/confirmations";
import { unseenTotal, useExternalActivityStore } from "@/agent/external/activity-store";
import { cn } from "@/lib/utils";

/** What the capsule and the agent view both say about external agents. */
export function useAgentState() {
  const status = useExternalAgentStore((state) => state.status);
  const activity = useExternalAgentStore((state) => state.activity);
  const running = useExternalAgentStore((state) => state.running > 0);
  const waitingCount = useExternalConfirmationsStore((state) => state.requests.filter((item) => item.status === "pending").length);
  const unseen = useExternalActivityStore((state) => state.unseen);
  const total = unseenTotal({ unseen });
  const sessions = status?.sessions ?? [];
  const count = sessions.length;
  const waiting = waitingCount > 0;
  return {
    status, activity, running, waitingCount, unseen, total, sessions, count, waiting,
    /** The capsule shows the agent part while something is connected or changes await a look. */
    present: count > 0 || total > 0,
  };
}

export function StatusDot({ waiting, running, connected }: { waiting: boolean; running: boolean; connected: boolean }) {
  const reduceMotion = useReducedMotion();
  return (
    <span aria-hidden className="relative flex size-1.5 shrink-0">
      {(running || waiting) && !reduceMotion && <span className={cn("absolute inset-0 animate-ping rounded-full opacity-60", waiting ? "bg-amber-500" : "bg-emerald-500")} />}
      <span className={cn("relative size-1.5 rounded-full", waiting ? "bg-amber-500" : connected ? "bg-emerald-500" : "bg-muted-foreground/50")} />
    </span>
  );
}

/**
 * The robot glyph for external agents, with the connection state as a dot on its upper right corner (empty space
 * in the icon, so the dot needs no ring to stay clear of it): green connected, pulsing green while it works,
 * pulsing amber while it waits for a yes, none while nothing is connected. The capsule and the tab share it.
 */
export function AgentGlyph({ waiting, running, connected }: { waiting: boolean; running: boolean; connected: boolean }) {
  const reduceMotion = useReducedMotion();
  const live = waiting || connected;
  return (
    <span aria-hidden className="relative flex shrink-0" data-testid="agent-glyph" data-live={live || undefined}>
      <Bot className="size-3.5" />
      {live && (
        <span className="absolute -right-[3px] -top-[2px] flex size-[6px]">
          {(running || waiting) && !reduceMotion && <span className={cn("absolute inset-0 animate-ping rounded-full opacity-60", waiting ? "bg-amber-500" : "bg-emerald-500")} />}
          <span className={cn("relative size-[6px] rounded-full", waiting ? "bg-amber-500" : "bg-emerald-500")} />
        </span>
      )}
    </span>
  );
}

/** The small count pill used on the capsule and the tabs. */
export function CountPill({ children, tone = "primary", testId }: { children: React.ReactNode; tone?: "primary" | "danger"; testId?: string }) {
  return (
    <span data-testid={testId}
      className={cn("flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-[10px] font-medium tabular-nums",
        tone === "danger" ? "bg-destructive text-white dark:text-neutral-950" : "bg-primary text-primary-foreground")}>
      {children}
    </span>
  );
}

export const countLabel = (value: number) => (value > 99 ? "99+" : String(value));
