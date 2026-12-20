import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sonner = vi.hoisted(() => {
  let next = 0;
  const show = (_message: unknown, _options?: { action?: { onClick: (event: React.MouseEvent<HTMLButtonElement>) => void } }) => ++next;
  return Object.assign(vi.fn(show), {
    success: vi.fn(show), error: vi.fn(show), warning: vi.fn(show), info: vi.fn(show), loading: vi.fn(show), dismiss: vi.fn(),
  });
});
vi.mock("sonner", () => ({ toast: sonner }));

const memory = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => { memory.set(key, value); },
  removeItem: (key: string) => { memory.delete(key); },
});

const { toast, showToast } = await import("./toast");
const { NOTICE_LIMIT, selectUnreadCount, selectUnreadError, useNoticeCenterStore } = await import("@/store/useNoticeCenterStore");

const state = () => useNoticeCenterStore.getState();
const click = {} as React.MouseEvent<HTMLButtonElement>;

beforeEach(() => {
  vi.useFakeTimers();
  state().clear();
  for (const mock of [sonner, sonner.success, sonner.error, sonner.warning, sonner.info, sonner.loading, sonner.dismiss]) mock.mockClear();
});
afterEach(() => { vi.useRealTimers(); });

describe("toasts in the notification center", () => {
  it("shows the toast as before and keeps a copy, newest first, with kind, title and description", () => {
    toast.success("Saved");
    toast.error("Could not save", { description: "The disk is full." });
    toast("Heads up");
    expect(sonner.success).toHaveBeenCalledWith("Saved", {});
    expect(sonner.error).toHaveBeenCalledWith("Could not save", { description: "The disk is full." });
    expect(sonner).toHaveBeenCalledWith("Heads up", {});
    expect(state().items.map(({ kind, title, description, read }) => ({ kind, title, description, read }))).toEqual([
      { kind: "default", title: "Heads up", description: undefined, read: false },
      { kind: "error", title: "Could not save", description: "The disk is full.", read: false },
      { kind: "success", title: "Saved", description: undefined, read: false },
    ]);
    expect(selectUnreadCount(state())).toBe(3);
    expect(selectUnreadError(state())).toBe(true);
  });

  it("keeps passing hints and progress out: inbox:false, loading toasts and titles that are not text", () => {
    toast("Press Esc again", { id: "tool-escape", inbox: false });
    toast.loading("Working…");
    toast("   ");
    expect(sonner).toHaveBeenCalledWith("Press Esc again", { id: "tool-escape" });
    expect(sonner.loading).toHaveBeenCalledWith("Working…", undefined);
    expect(state().items).toEqual([]);
  });

  it("updates one entry when a toast is shown again under the same id", () => {
    toast("claude-code made 1 change", { id: "external-activity-s1", source: "external-agent" });
    toast.success("Other");
    state().markAllRead();
    toast("claude-code made 3 changes", { id: "external-activity-s1", source: "external-agent" });
    expect(state().items.map(({ title, source, read }) => ({ title, source, read }))).toEqual([
      { title: "claude-code made 3 changes", source: "external-agent", read: false },
      { title: "Other", source: "app", read: true },
    ]);
  });

  it("folds the same notice repeated within a minute into one entry that counts up", () => {
    toast.success("Copied");
    vi.advanceTimersByTime(30_000);
    toast.success("Copied");
    expect(state().items.map(({ title, count }) => ({ title, count }))).toEqual([{ title: "Copied", count: 2 }]);

    state().markAllRead();
    vi.advanceTimersByTime(30_000);
    toast.success("Copied");
    expect(state().items.map(({ count, read }) => ({ count, read }))).toEqual([{ count: 3, read: false }]);

    toast.error("Copied");
    vi.advanceTimersByTime(61_000);
    toast.error("Copied");
    expect(state().items.map(({ kind, count }) => ({ kind, count }))).toEqual([
      { kind: "error", count: 1 }, { kind: "error", count: 1 }, { kind: "success", count: 3 },
    ]);
  });

  it("does not hand the center's own options to sonner", () => {
    toast("Hello", { id: "x", duration: 1000, source: "external-agent", inbox: true });
    expect(sonner).toHaveBeenCalledWith("Hello", { id: "x", duration: 1000 });
  });

  it("marks only the notices seen at close, even when the same key gets updated during the animation", () => {
    toast.success("Saved");
    toast.error("Failed", { id: "job" });
    const seen = state().items;
    toast.error("Failed", { id: "job" });
    toast.info("New");
    state().markAllRead(seen);
    expect(state().items.map(item => [item.title, item.read])).toEqual([["New", false], ["Failed", false], ["Saved", true]]);
    expect(selectUnreadError(state())).toBe(true);
  });

  it.each(["toast", "center"])("consumes the action across both buttons when the %s is clicked first", first => {
    const onClick = vi.fn();
    const id = toast("Deleted", { action: { label: "Undo", onClick } });
    const key = state().items[0].key;
    const popup = sonner.mock.calls[0][1]!.action!;
    if (first === "toast") popup.onClick(click);
    state().runAction(key, click);
    if (first === "center") expect(sonner.dismiss).toHaveBeenCalledWith(id);
    popup.onClick(click);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith(click);
    expect(state().actions[key]).toBeUndefined();
    expect(state().items[0].read).toBe(true);
  });

  it("keeps separate undo callbacks for identical messages about different operations", () => {
    const undo = vi.fn();
    toast("Deleted", { action: { label: "Undo", onClick: undo } });
    toast("Deleted", { action: { label: "Undo", onClick: vi.fn() } });
    expect(state().items).toHaveLength(2);
    sonner.mock.calls[0][1]!.action!.onClick(click);
    expect(undo).toHaveBeenCalledTimes(1);
    expect(state().actions[state().items[0].key]).toBeDefined();
  });

  it("keeps a toast's action only as long as the toast would show it, and runs it once", async () => {
    const onClick = vi.fn();
    toast("Deleted", { id: "undo-1", duration: 5000, action: { label: "Undo", onClick } });
    const key = state().items[0].key;
    expect(state().actions[key]?.label).toBe("Undo");

    state().runAction(key, click);
    await vi.advanceTimersByTimeAsync(0);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(state().actions[key]).toBeUndefined();
    expect(state().items[0].read).toBe(true);
    state().runAction(key, click);
    expect(onClick).toHaveBeenCalledTimes(1);

    toast("Deleted again", { id: "undo-2", duration: 5000, action: { label: "Undo", onClick } });
    const second = state().items[0].key;
    vi.advanceTimersByTime(4999);
    expect(state().actions[second]).toBeDefined();
    vi.advanceTimersByTime(2);
    expect(state().actions[second]).toBeUndefined();
    expect(state().items[0].title).toBe("Deleted again");
  });

  it("counts a toast closed from code as read, and leaves the others", () => {
    toast("Look at the activity", { id: "external-activity-s1" });
    toast.success("Done");
    toast.dismiss("external-activity-s1");
    expect(sonner.dismiss).toHaveBeenCalledWith("external-activity-s1");
    expect(state().items.map(({ title, read }) => ({ title, read }))).toEqual([
      { title: "Done", read: false },
      { title: "Look at the activity", read: true },
    ]);
  });

  it("marks, removes and clears entries, and keeps the newest hundred", () => {
    for (let index = 0; index < NOTICE_LIMIT + 5; index++) toast(`Notice ${index}`);
    expect(state().items).toHaveLength(NOTICE_LIMIT);
    expect(state().items[0].title).toBe(`Notice ${NOTICE_LIMIT + 4}`);
    const [first, second] = state().items;
    state().markRead(first.key);
    expect(selectUnreadCount(state())).toBe(NOTICE_LIMIT - 1);
    state().remove(second.key);
    expect(state().items).toHaveLength(NOTICE_LIMIT - 1);
    state().markAllRead();
    expect(selectUnreadCount(state())).toBe(0);
    state().clear();
    expect(state().items).toEqual([]);
  });

  it("puts cleared notices back below what arrived since, without their actions", () => {
    toast("Old");
    toast.success("Saved", { action: { label: "Undo", onClick: () => undefined } });
    const before = state().items;
    state().clear();
    toast.error("New problem");
    state().restore(before);
    expect(state().items.map((item) => item.title)).toEqual(["New problem", "Saved", "Old"]);
    expect(state().actions).toEqual({});
    state().restore(before);
    expect(state().items).toHaveLength(3);
  });

  it("is the only module that shows sonner toasts, so nothing skips the center", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const { join, relative, sep } = await import("node:path");
    const root = join(process.cwd(), "src");
    const importsToast = /import\s*\{[^}]*\btoast\b[^}]*\}\s*from\s*["']sonner["']/;
    const allowed = new Set([["utils", "toast.ts"].join(sep)]);
    const offenders: string[] = [];
    const walk = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) { walk(path); continue; }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        const name = relative(root, path);
        if (!allowed.has(name) && importsToast.test(readFileSync(path, "utf8"))) offenders.push(name);
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });

  it("showToast keeps its duplicate guard and routes by type", () => {
    showToast("Copied", "success");
    showToast("Copied", "success");
    showToast("Failed", "error");
    showToast("Busy", "loading");
    expect(sonner.success).toHaveBeenCalledTimes(1);
    expect(state().items.map((item) => item.title)).toEqual(["Failed", "Copied"]);
  });
});
