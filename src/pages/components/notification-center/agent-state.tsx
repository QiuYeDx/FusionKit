import { Bot } from "lucide-react";
import { useReducedMotion } from "motion/react";
import { useExternalAgentStore } from "@/agent/external/store";
import { useExternalConfirmationsStore } from "@/agent/external/confirmations";
import { unseenTotal, useExternalActivityStore } from "@/agent/external/activity-store";
import { cn } from "@/lib/utils";

/** What the capsule and the panel's agent card both say about external agents. */
export function useAgentState() {
  const status = useExternalAgentStore((state) => state.status);
  const activity = useExternalAgentStore((state) => state.activity);
  const running = useExternalAgentStore((state) => state.running > 0);
  const waitingCount = useExternalConfirmationsStore((state) => state.requests.filter((item) => item.status === "pending").length);
  const unseen = useExternalActivityStore((state) => state.unseen);
  const total = unseenTotal({ unseen });
  const sessions = status?.sessions ?? [];
  const count = sessions.length;
  return {
    status, activity, running, waitingCount, unseen, total, sessions, count, waiting: waitingCount > 0,
    /** The capsule shows the agent part while something is connected or changes await a look. */
    present: count > 0 || total > 0,
  };
}

/**
 * The robot glyph for external agents, with the connection state as a dot on its upper right corner (empty space
 * in the icon, so the dot needs no ring to stay clear of it): green connected, pulsing green while it works,
 * pulsing amber while it waits for a yes, none while nothing is connected. It is the only place the state dot appears.
 */
export function AgentGlyph({ waiting, running, connected, className }: { waiting: boolean; running: boolean; connected: boolean; className?: string }) {
  const reduceMotion = useReducedMotion();
  const live = waiting || connected;
  const tone = waiting ? "bg-amber-500" : "bg-emerald-500";
  return (
    <span aria-hidden className="relative flex shrink-0" data-testid="agent-glyph" data-live={live || undefined}>
      <Bot className={cn("size-3.5", className)} />
      {live && (
        <span className="absolute -right-px -top-px flex size-[5px]">
          {(running || waiting) && !reduceMotion && <span className={cn("absolute inset-0 animate-ping rounded-full opacity-60", tone)} />}
          <span className={cn("relative size-[5px] rounded-full", tone)} />
        </span>
      )}
    </span>
  );
}

export const countLabel = (value: number) => (value > 99 ? "99+" : String(value));
