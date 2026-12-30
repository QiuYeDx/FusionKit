import { describeIssues, EXTERNAL_TOOLS, isExternalToolName, type ExternalToolName } from "./catalog";
import type { ExternalAgentApi, ExternalToolCall, ExternalToolOutcome } from "./contract";
import { ExternalToolError, redactSecrets, type ExternalToolContext } from "./errors";
import { useExternalAgentStore } from "./store";
import type { ActivityNote } from "./activity";
import { deriveNote, isEmptyNote } from "./activity-note";
import { forgetEndedSessions } from "./confirmations";
import { EXTERNAL_TOOL_IMPLEMENTATIONS, type ExternalToolImplementations } from "./tools";

/**
 * Runs one call; every failure becomes a stable code with bounded, redacted detail.
 * `note` collects what the activity record says about the call.
 */
export async function runExternalTool(call: ExternalToolCall, signal: AbortSignal, registry: Partial<ExternalToolImplementations>, note: ActivityNote = {}): Promise<ExternalToolOutcome> {
  if (!isExternalToolName(call.tool) || !registry[call.tool]) return { ok: false, error: "unknown_tool" };
  const name: ExternalToolName = call.tool;
  const parsed = EXTERNAL_TOOLS[name].inputSchema.safeParse(call.arguments ?? {});
  if (!parsed.success) return { ok: false, error: "invalid_arguments", detail: { issues: describeIssues(parsed.error) } };
  const ctx: ExternalToolContext = { sessionId: call.sessionId, client: call.client, signal, note };
  try {
    if (signal.aborted) return { ok: false, error: "cancelled" };
    const run = registry[name] as (input: unknown, ctx: ExternalToolContext) => Promise<unknown>;
    const data = await run(parsed.data, ctx);
    if (signal.aborted) return { ok: false, error: "cancelled" };
    Object.assign(note, deriveNote(name, data));
    return { ok: true, data };
  } catch (error) {
    if (signal.aborted || (error instanceof Error && error.name === "AbortError")) return { ok: false, error: "cancelled" };
    if (error instanceof ExternalToolError) return { ok: false, error: error.code, ...(error.detail ? { detail: error.detail } : {}) };
    const reason = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 600);
    return { ok: false, error: "tool_failed", detail: { reason } };
  }
}

/**
 * Listens for external agents' tool calls from the main process, runs them and
 * answers. Returns the function that stops listening.
 */
export function installExternalAgentHost(given?: ExternalAgentApi | null,
  registry: Partial<ExternalToolImplementations> = EXTERNAL_TOOL_IMPLEMENTATIONS): () => void {
  const api = given === undefined ? (typeof window === "undefined" ? undefined : window.externalAgent) : given;
  if (!api) return () => {};
  let disposed = false;
  let receivedStatus = false;
  const running = new Map<string, AbortController>();
  // A confirmation can outlive its original RPC reply. Keep the connection's
  // cancellation signal alive until disconnect, including during a later approval.
  const sessions = new Map<string, AbortController>();
  const stopStatus = api.onStatus((status) => {
    receivedStatus = true;
    const live = new Set(status.enabled && status.state === "running" ? status.sessions.map(session => session.id) : []);
    for (const [id, session] of sessions) if (!live.has(id)) {
      sessions.delete(id);
      session.abort();
    }
    useExternalAgentStore.getState().setStatus(status);
    forgetEndedSessions(live);
  });
  const stopCancel = api.onCancel(({ callId }) => running.get(callId)?.abort());
  const stopCall = api.onCall((call) => {
    const controller = new AbortController();
    const session = sessions.get(call.sessionId) ?? new AbortController();
    sessions.set(call.sessionId, session);
    running.set(call.callId, controller);
    const signal = AbortSignal.any([controller.signal, session.signal]);
    const note: ActivityNote = {};
    useExternalAgentStore.setState(state => ({ running: state.running + 1 }));
    void runExternalTool(call, signal, registry, note).then(async (result) => {
      running.delete(call.callId);
      useExternalAgentStore.setState(state => ({ running: Math.max(0, state.running - 1) }));
      // A late result cannot bring a disconnected session back into the activity panel.
      const store = useExternalAgentStore.getState();
      if (!disposed && !session.signal.aborted && (!receivedStatus || store.status?.sessions.some(session => session.id === call.sessionId))) {
        store.record(call.sessionId, { callId: call.callId, tool: call.tool, ok: result.ok, ...(!result.ok ? { error: result.error } : {}), at: Date.now() });
      }
      try { await api.respond({ callId: call.callId, result, ...(isEmptyNote(note) ? {} : { activity: note }) }); }
      catch { /* The main process already gave up on this call. */ }
    });
  });
  void api.getStatus().then((result) => {
    if (!disposed && !receivedStatus && result.ok) useExternalAgentStore.getState().setStatus(result.value);
  }).catch(() => undefined);
  api.ready();
  return () => {
    disposed = true;
    stopCall(); stopCancel(); stopStatus();
    for (const session of sessions.values()) session.abort();
    sessions.clear();
    running.clear();
    forgetEndedSessions(new Set());
  };
}
