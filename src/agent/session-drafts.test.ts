import { afterEach, expect, it, vi } from "vitest";
import { forgetAllSessionDrafts, forgetSessionDraft, onSessionDraftFilled, readSessionDraft, restoreSessionQuestion,
  subscribeSessionDrafts, writeSessionDraft } from "./session-drafts";

afterEach(forgetAllSessionDrafts);

it("shares live drafts without moving text between conversations or duplicating a restored question", () => {
  const changed = vi.fn(), focus = vi.fn();
  const stop = subscribeSessionDrafts(changed), unlisten = onSessionDraftFilled(focus);
  try {
    writeSessionDraft("a", "my notes");
    writeSessionDraft("b", "another conversation");
    restoreSessionQuestion("a", "first question");
    restoreSessionQuestion("a", "first question");
    expect(readSessionDraft("a")).toBe("first question\nmy notes");
    expect(focus).toHaveBeenLastCalledWith("a", "first question\nmy notes");
    expect(changed).toHaveBeenCalledTimes(3);
    forgetSessionDraft("a");
    expect(readSessionDraft("a")).toBe("");
    expect(readSessionDraft("b")).toBe("another conversation");
    expect(changed).toHaveBeenCalledTimes(4);
  } finally { stop(); unlisten(); }
});
