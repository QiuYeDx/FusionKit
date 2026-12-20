import type { MouseEvent } from "react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

/**
 * The notification center's list: every toast the app showed, newest first, kept across restarts.
 * (`useNotificationStore` is the unrelated switch for system notifications.)
 */
export type NoticeKind = "default" | "success" | "error" | "warning" | "info";
/** Where a notice came from, for its icon. */
export type NoticeSource = "app" | "external-agent";

export interface NoticeAction {
  label: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void | Promise<void>;
}

export interface NoticeItem {
  /** One entry per key: a toast shown again under the same id updates its entry instead of adding one. */
  key: string;
  kind: NoticeKind;
  title: string;
  description?: string;
  source: NoticeSource;
  /** When it last appeared. */
  at: number;
  read: boolean;
  /** How many times the same notice came in a row, each within a minute of the one before. */
  count: number;
}

export interface NoticeEntry {
  key: string;
  kind: NoticeKind;
  title: string;
  description?: string;
  source?: NoticeSource;
  action?: NoticeAction;
  /** How long the toast's action stays usable here; Infinity keeps it until used. */
  actionMs?: number;
  now?: number;
}

export const NOTICE_LIMIT = 100;
/** The same notice again within this time folds into the previous one instead of listing it twice. */
export const NOTICE_REPEAT_MS = 60_000;
const STORAGE_KEY = "fusionkit-notice-center";

interface NoticeCenterState {
  /** Newest first. */
  items: NoticeItem[];
  /** Memory only: an action (undo, view) is only valid for as long as its toast would have been, and not after a restart. */
  actions: Record<string, NoticeAction>;
  push: (entry: NoticeEntry) => void;
  markRead: (key: string) => void;
  markAllRead: (seen?: readonly NoticeItem[]) => void;
  consumeAction: (key: string, action: NoticeAction) => void;
  remove: (key: string) => void;
  clear: () => void;
  /** Puts cleared notices back below anything that arrived since. Their actions are gone for good. */
  restore: (items: NoticeItem[]) => void;
  /** Runs a notice's action once and drops it, like the toast's own button. */
  runAction: (key: string, event: MouseEvent<HTMLButtonElement>) => void;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

function forgetTimer(key: string) {
  const timer = timers.get(key);
  if (timer !== undefined) clearTimeout(timer);
  timers.delete(key);
}

function withoutAction(actions: Record<string, NoticeAction>, key: string): Record<string, NoticeAction> {
  if (!(key in actions)) return actions;
  const { [key]: _dropped, ...rest } = actions;
  return rest;
}

export const useNoticeCenterStore = create<NoticeCenterState>()(persist((set, get) => ({
  items: [],
  actions: {},
  push: ({ key: entryKey, kind, title, description, source = "app", action, actionMs, now = Date.now() }) => {
    const latest = get().items[0];
    // Identical labels may undo different edits. Never merge a live action into a different key.
    const repeat = latest && !action && !get().actions[latest.key] && latest.key !== entryKey && latest.kind === kind && latest.title === title && latest.description === description
      && latest.source === source && now - latest.at < NOTICE_REPEAT_MS;
    // Same notice again: it keeps its place at the top and counts up, under the key it already has.
    const key = repeat ? latest.key : entryKey;
    const previous = get().items.find((existing) => existing.key === key);
    forgetTimer(key);
    const same = previous && previous.kind === kind && previous.title === title && previous.description === description;
    const item: NoticeItem = { key, kind, title, ...(description ? { description } : {}), source, at: now, read: false, count: same ? previous.count + 1 : 1 };
    set((state) => ({
      items: [item, ...state.items.filter((existing) => existing.key !== key)].slice(0, NOTICE_LIMIT),
      actions: action ? { ...state.actions, [key]: action } : withoutAction(state.actions, key),
    }));
    if (action && actionMs !== undefined && Number.isFinite(actionMs)) {
      timers.set(key, setTimeout(() => {
        timers.delete(key);
        set((state) => ({ actions: withoutAction(state.actions, key) }));
      }, actionMs));
    }
  },
  markRead: (key) => set((state) => state.items.some((item) => item.key === key && !item.read)
    ? { items: state.items.map((item) => item.key === key ? { ...item, read: true } : item) }
    : state),
  markAllRead: (seen = get().items) => {
    // A repeat or an update under the same key is a new object, even within the same millisecond.
    const snapshot = new Set(seen);
    if (get().items.some(item => !item.read && snapshot.has(item))) {
      set((state) => ({ items: state.items.map(item => !item.read && snapshot.has(item) ? { ...item, read: true } : item) }));
    }
  },
  consumeAction: (key, action) => {
    if (get().actions[key] !== action) return;
    forgetTimer(key);
    set((state) => ({
      actions: withoutAction(state.actions, key),
      items: state.items.map(item => item.key === key ? { ...item, read: true } : item),
    }));
  },
  remove: (key) => {
    forgetTimer(key);
    set((state) => ({ items: state.items.filter((item) => item.key !== key), actions: withoutAction(state.actions, key) }));
  },
  clear: () => {
    for (const key of [...timers.keys()]) forgetTimer(key);
    set({ items: [], actions: {} });
  },
  restore: (items) => set((state) => {
    const present = new Set(state.items.map((item) => item.key));
    return { items: [...state.items, ...items.filter((item) => !present.has(item.key))].slice(0, NOTICE_LIMIT) };
  }),
  runAction: (key, event) => {
    const action = get().actions[key];
    if (!action) return;
    get().consumeAction(key, action);
    void Promise.resolve(action.onClick(event)).catch(() => undefined);
  },
}), {
  name: STORAGE_KEY,
  version: 1,
  // Always there in the app; the fallback only keeps tests that run without a browser quiet.
  storage: createJSONStorage(() => globalThis.localStorage ?? { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }),
  partialize: (state) => ({ items: state.items }),
}));

export const selectUnreadCount = (state: Pick<NoticeCenterState, "items">) => state.items.reduce((sum, item) => sum + (item.read ? 0 : 1), 0);
export const selectUnreadError = (state: Pick<NoticeCenterState, "items">) => state.items.some((item) => !item.read && item.kind === "error");
