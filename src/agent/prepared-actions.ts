import { create } from "zustand";
import useAgentStore from "@/store/agent/useAgentStore";
import { onSessionRemoved } from "./turn-context";
import type { AgentCapabilityKey } from "./capability-catalog";
import type { MediaLossCount } from "@/services/media-converter/agent-labels";
import type { ProposalCounts, ProposalItem } from "@/translation-knowledge/proposal";

export interface PreparedActionResult { success: boolean; data?: unknown; error?: string }
export interface PreparedActionReceipt {
  phase: "preparation" | "submission";
  total: number;
  successCount: number;
  failureCount: number;
  items: { id: string; name: string; status: "ready" | "queued" | "failed"; error?: string; taskId?: string }[];
}
export interface PreparedAction {
  id: string;
  sessionId: string;
  title: string;
  summary: string;
  summaryKey?: "home:prepared_translation_summary" | "home:prepared_transcription_summary" | "home:prepared_knowledge_summary" | "home:prepared_media_compress_summary" | "home:prepared_media_convert_summary" | "home:prepared_media_extract_summary";
  summaryValues?: Record<string, string | number>;
  preparationReceipt?: PreparedActionReceipt;
  toolKey: AgentCapabilityKey;
  /** Only the user confirms it, in every execution mode (writes the user must see first). */
  requiresConfirmation?: boolean;
  /** A translation materials change: what the card lists. Confirming saves it, enabled at once. */
  knowledge?: PreparedKnowledgeChanges;
  /** A media conversion: what it loses, and the files it replaces (moved to the recycle bin or Trash first). */
  media?: { losses: MediaLossCount[]; replaces: string[] };
  status: "ready" | "running" | "completed" | "failed" | "dismissed";
  updatedAt?: number;
  error?: string;
  result?: unknown;
}
export interface PreparedKnowledgeChanges { items: ProposalItem[]; counts: ProposalCounts }
interface ActionCallbacks {
  execute: () => Promise<PreparedActionResult>;
  cleanup?: () => void | Promise<void>;
}
interface PreparedActionsState {
  actions: PreparedAction[];
  confirmAction: (id: string) => Promise<void>;
  dismissAction: (id: string) => void;
}
const callbacks = new Map<string, ActionCallbacks>();
const MAX_READY_ACTIONS = 12;
const MAX_ACTION_HISTORY = 50;
let sequence = 0;

async function cleanup(entry: ActionCallbacks | undefined): Promise<void> {
  try { await entry?.cleanup?.(); }
  catch { /* Capability owners retain failed revocations in their own retry queue. */ }
}

/** No persist middleware: authority and callbacks must never survive an application restart. */
export const usePreparedActionsStore = create<PreparedActionsState>((set, get) => ({
  actions: [],
  confirmAction: async (id) => {
    const action = get().actions.find(item => item.id === id);
    if (!action || action.status !== "ready") return;
    // A card is confirmed from its own session; a deleted session's cards are void.
    if (!useAgentStore.getState().hasSession(action.sessionId)) {
      get().dismissAction(id);
      return;
    }
    const entry = callbacks.get(id);
    callbacks.delete(id);
    // Claim before the first await. UI clicks and automatic execution share this path.
    set(state => ({ actions: state.actions.map(item => item.id === id ? { ...item, status: "running", updatedAt: Date.now() } : item) }));
    try {
      const result = entry ? await entry.execute() : { success: false, error: "prepared_action_expired" };
      set(state => ({ actions: state.actions.map(item => item.id === id ? {
        ...item, status: result.success ? "completed" : "failed", updatedAt: Date.now(),
        ...(result.data !== undefined ? { result: result.data } : {}),
        ...(!result.success ? { error: result.error ?? "prepared_action_failed" } : {}),
      } : item) }));
    } catch {
      set(state => ({ actions: state.actions.map(item => item.id === id ? { ...item, status: "failed", updatedAt: Date.now(), error: "prepared_action_failed" } : item) }));
    } finally { await cleanup(entry); }
  },
  dismissAction: id => {
    const action = get().actions.find(item => item.id === id);
    if (!action || action.status !== "ready") return;
    const entry = callbacks.get(id);
    callbacks.delete(id);
    set(state => ({ actions: state.actions.map(item => item.id === id ? { ...item, status: "dismissed", updatedAt: Date.now() } : item) }));
    useAgentStore.getState().forSession(action.sessionId).appendLog("status_change", "prepared_action_dismissed", { actionId: id });
    void cleanup(entry);
  },
}));

export function registerPreparedAction(input: Pick<PreparedAction, "sessionId" | "title" | "summary" | "toolKey" | "summaryKey" | "summaryValues" | "preparationReceipt" | "requiresConfirmation" | "knowledge" | "media"> & ActionCallbacks): PreparedAction {
  if (!useAgentStore.getState().hasSession(input.sessionId)) throw new Error("agent_session_changed");
  const current = usePreparedActionsStore.getState().actions;
  if (current.filter(item => item.status === "ready" || item.status === "running").length >= MAX_READY_ACTIONS) throw new Error("prepared_action_limit");
  const action: PreparedAction = { id: `prepared-${Date.now()}-${++sequence}`, sessionId: input.sessionId,
    title: input.title.slice(0, 200), summary: input.summary.slice(0, 2000), toolKey: input.toolKey, status: "ready", updatedAt: Date.now(),
    ...(input.summaryKey ? { summaryKey: input.summaryKey, summaryValues: input.summaryValues } : {}),
    ...(input.preparationReceipt ? { preparationReceipt: input.preparationReceipt } : {}),
    ...(input.requiresConfirmation ? { requiresConfirmation: true } : {}), ...(input.knowledge ? { knowledge: input.knowledge } : {}), ...(input.media ? { media: input.media } : {}) };
  callbacks.set(action.id, { execute: input.execute, cleanup: input.cleanup });
  const active = current.filter(item => item.status === "ready" || item.status === "running");
  const terminal = current.filter(item => item.status !== "ready" && item.status !== "running").slice(-(MAX_ACTION_HISTORY - active.length - 1));
  usePreparedActionsStore.setState({ actions: [...terminal, ...active, action] });
  // The session log keeps the action's life, so a card that never appeared can be traced.
  useAgentStore.getState().forSession(action.sessionId).appendLog("status_change", "prepared_action_registered", { actionId: action.id, sessionId: action.sessionId, toolKey: action.toolKey });
  return action;
}

// Switching sessions keeps every card; deleting a session voids its own.
onSessionRemoved((sessionId) => {
  for (const action of usePreparedActionsStore.getState().actions) {
    if (action.sessionId === sessionId) usePreparedActionsStore.getState().dismissAction(action.id);
  }
});
