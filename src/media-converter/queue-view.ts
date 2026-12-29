import type { ItemSummary } from "./contract";
export const QUEUE_VIEWS = ["all", "pending", "active", "attention", "done"] as const;
export type QueueView = typeof QUEUE_VIEWS[number];

export function queueView(item: Pick<ItemSummary, "state">): Exclude<QueueView, "all"> {
  switch (item.state.status) {
    case "idle": case "analyzing": return "pending";
    case "running": case "queued": return "active";
    case "succeeded": return "done";
    default: return "attention";
  }
}

export function queueSubset(items: readonly ItemSummary[], filter: QueueView, query: string, reason = "all") {
  const counts = { all: items.length, pending: 0, active: 0, attention: 0, done: 0 };
  const reasons = new Map<ItemSummary["state"]["status"], number>();
  const term = query.trim().normalize().toLowerCase();
  const visible = items.filter(item => {
    const view = queueView(item);
    counts[view]++;
    const status = item.state.status;
    if (view === "attention") reasons.set(status, (reasons.get(status) ?? 0) + 1);
    if (filter !== "all" && view !== filter) return false;
    if (filter === "attention" && reason !== "all" && status !== reason) return false;
    return !term || [item.displayName, item.folderName, item.folderHint, ...(item.result?.outputs.map(o => o.fileName) ?? [])]
      .some(label => label?.normalize().toLowerCase().includes(term));
  });
  return { visible, counts, reasons };
}

export function bulkTargets(visible: ItemSummary[], checked: ReadonlySet<string>, ready: ReadonlySet<string>) {
  const chosen = visible.filter(item => checked.has(item.id));
  return {
    chosen, start: chosen.filter(item => ready.has(item.id)).map(item => item.id),
    retry: chosen.filter(item => ["failed", "cancelled", "interrupted", "input_changed"].includes(item.state.status)),
    remove: chosen.filter(item => queueView(item) !== "active").map(item => item.id),
    cancel: chosen.filter(item => queueView(item) === "active").map(item => item.id),
  };
}
