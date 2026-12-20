import { toast as sonner, type Action, type ExternalToast } from "sonner";
import { useNoticeCenterStore, type NoticeAction, type NoticeKind, type NoticeSource } from "@/store/useNoticeCenterStore";

const DEDUP_WINDOW_MS = 1500;
const recentToasts = new Map<string, number>();
/** Sonner's own default, which an action in the notification center follows. */
const DEFAULT_DURATION_MS = 4000;

function isDuplicate(key: string): boolean {
  const now = Date.now();
  const last = recentToasts.get(key);
  if (last && now - last < DEDUP_WINDOW_MS) return true;
  recentToasts.set(key, now);
  if (recentToasts.size > 20) {
    for (const [k, ts] of recentToasts) {
      if (now - ts >= DEDUP_WINDOW_MS) recentToasts.delete(k);
    }
  }
  return false;
}

export type ToastOptions = ExternalToast & {
  /** false keeps a passing hint (such as "press Esc again") out of the notification center. */
  inbox?: boolean;
  /** Who the notice is from; the notification center shows a matching icon. */
  source?: NoticeSource;
};

type ToastMessage = Parameters<typeof sonner>[0];

/** Sonner ids restart every launch, so the center gets its own keys; a toast's explicit id stays its key. */
const launch = Date.now().toString(36);
const keyBySonnerId = new Map<string, string>();

function plainText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function emit(kind: NoticeKind, message: ToastMessage, options: ToastOptions = {}): string | number {
  const { inbox = true, source = "app", ...toastOptions } = options;
  const title = plainText(message);
  const original = toastOptions.action;
  let action: NoticeAction | undefined;
  if (inbox && title && original && typeof original === "object" && "onClick" in original
    && "label" in original && typeof original.label === "string" && original.label.trim() && typeof original.onClick === "function") {
    // Both buttons share one claim, taken before the callback can re-enter or await.
    let used = false;
    const invoke = (event: Parameters<Action["onClick"]>[0], fromCenter: boolean) => {
      if (used) return;
      used = true;
      if (fromCenter) sonner.dismiss(id);
      else useNoticeCenterStore.getState().consumeAction(key, shared);
      return original.onClick(event);
    };
    const shared: NoticeAction = { label: original.label, onClick: event => invoke(event, true) };
    action = shared;
    toastOptions.action = { ...original, onClick: event => invoke(event, false) };
  }
  const id = kind === "default" ? sonner(message, toastOptions) : sonner[kind](message, toastOptions);
  const key = toastOptions.id !== undefined ? `id:${toastOptions.id}` : `auto:${launch}:${id}`;
  if (inbox && title) {
    keyBySonnerId.set(String(id), key);
    if (keyBySonnerId.size > 200) keyBySonnerId.delete(keyBySonnerId.keys().next().value as string);
    useNoticeCenterStore.getState().push({
      key, kind, title, source,
      description: plainText(toastOptions.description),
      action,
      actionMs: toastOptions.duration ?? DEFAULT_DURATION_MS,
    });
  }
  return id;
}

/**
 * Sonner's `toast`, plus a copy of every notice in the notification center. Use this instead of importing
 * from "sonner". Loading toasts are progress, not news, and stay out of the center.
 */
export const toast = Object.assign(
  (message: ToastMessage, options?: ToastOptions) => emit("default", message, options),
  {
    message: (message: ToastMessage, options?: ToastOptions) => emit("default", message, options),
    success: (message: ToastMessage, options?: ToastOptions) => emit("success", message, options),
    error: (message: ToastMessage, options?: ToastOptions) => emit("error", message, options),
    warning: (message: ToastMessage, options?: ToastOptions) => emit("warning", message, options),
    info: (message: ToastMessage, options?: ToastOptions) => emit("info", message, options),
    loading: (message: ToastMessage, options?: ExternalToast) => sonner.loading(message, options),
    /** Closing a toast from code means what it said is handled, so its entry in the center counts as read. */
    dismiss: (id?: string | number) => {
      if (id !== undefined) {
        const key = keyBySonnerId.get(String(id)) ?? `id:${id}`;
        useNoticeCenterStore.getState().markRead(key);
      }
      return sonner.dismiss(id);
    },
  },
);

export const showToast = (
  message: string,
  type: "default" | "success" | "error" | "warning" | "loading" = "default",
  options?: ToastOptions,
) => {
  if (isDuplicate(`${type}:${message}`)) return;

  switch (type) {
    case "success":
      toast.success(message, options);
      break;
    case "error":
      toast.error(message, options);
      break;
    case "warning":
      toast.warning(message, options);
      break;
    case "loading":
      toast.loading(message, options);
      break;
    default:
      toast(message, options);
      break;
  }
};
