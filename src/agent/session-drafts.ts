// ---------------------------------------------------------------------------
// Unsent input per session, shared by the home page and the floating panel.
// Kept in memory only, like the composer draft has always been.
// ---------------------------------------------------------------------------

const drafts = new Map<string, string>();
const listeners = new Set<() => void>();

export function subscribeSessionDrafts(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function readSessionDraft(sessionId: string): string {
  return drafts.get(sessionId) ?? "";
}

export function writeSessionDraft(sessionId: string, text: string): void {
  if (readSessionDraft(sessionId) === text) return;
  if (text) drafts.set(sessionId, text);
  else drafts.delete(sessionId);
  for (const listener of listeners) listener();
}

export function forgetSessionDraft(sessionId: string): void {
  writeSessionDraft(sessionId, "");
}

export function forgetAllSessionDrafts(): void {
  drafts.clear();
  for (const listener of listeners) listener();
}

const fillListeners = new Set<(sessionId: string, text: string) => void>();

/**
 * Puts text into a session's composer the way a suggestion does, for example an example task
 * from the welcome wizard: a composer on screen shows it at once, a later one reads the draft.
 */
export function fillSessionDraft(sessionId: string, text: string): void {
  writeSessionDraft(sessionId, text);
  for (const listener of fillListeners) listener(sessionId, text);
}

/** A failed request can be edited without losing new work or queuing a second send. */
export function restoreSessionQuestion(sessionId: string, text: string): void {
  const draft = readSessionDraft(sessionId);
  if (!text.trim()) return;
  fillSessionDraft(sessionId, !draft.trim() ? text : draft === text || draft.startsWith(text + "\n") ? draft : text + "\n" + draft);
}

export function onSessionDraftFilled(listener: (sessionId: string, text: string) => void): () => void {
  fillListeners.add(listener);
  return () => { fillListeners.delete(listener); };
}
