import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Search } from "lucide-react";
import type { ItemSummary } from "@/media-converter/contract";
import { bulkTargets, queueSubset, QUEUE_VIEWS, type QueueView } from "@/media-converter/queue-view";
import { mediaErrorCodeOf, type MediaConverterController } from "@/services/media-converter/controller";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { showToast } from "@/utils/toast";
import ConfirmDialog from "@/components/ConfirmDialog";
import { ITEM_STATUS_LABELS, requestErrorLabel } from "./labels";

export function useQueueTools({ items, idle, single, controller, start, cancel, disabled, route }: {
  items: readonly ItemSummary[]; idle: ItemSummary[]; controller: MediaConverterController; start: (ids: string[]) => void;
  cancel: (ids: string[]) => void; disabled: boolean; route: string; single: boolean;
}) {
  const { t } = useTranslation("media");
  const [filter, setFilter] = useState<QueueView>("all");
  const [reason, setReason] = useState("all");
  const [query, setQuery] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [checked, setChecked] = useState(new Set<string>());
  const [remove, setRemove] = useState<string[] | null>(null);
  const [removeCount, setRemoveCount] = useState(0);
  const [working, setWorking] = useState(false);
  const clear = useCallback(() => {
    setFilter("all"); setQuery(""); setChecked(new Set()); setReason("all"); setSelecting(false);
  }, []);
  useEffect(clear, [route, clear]);
  useEffect(() => { if (!items.length) clear(); }, [items.length, clear]);
  const { visible, counts, reasons } = useMemo(() => queueSubset(items, filter, query, reason), [items, filter, query, reason]);
  const multi = bulkTargets(visible, checked, new Set(idle.map(i => i.id)));
  const filtered = filter !== "all" || !!query.trim();
  const select = useCallback((id: string) => setChecked(previous => {
    const next = new Set(previous);
    if (!next.delete(id)) next.add(id);
    return next;
  }), []);
  async function run(work: () => Promise<{ affected: number }>) {
    if (working) return;
    setWorking(true);
    try {
      const { affected } = await work();
      showToast(t("bulk.affected", { amount: affected }));
      setChecked(new Set());
    } catch (error) { showToast(t(requestErrorLabel(mediaErrorCodeOf(error))), "error"); }
    finally { setWorking(false); }
  }
  const views = { all: t("bulk.all"), pending: t("bulk.pending"), active: t("bulk.active"), attention: t("bulk.attention"), done: t("bulk.done") };
  const kept = multi.retry.reduce((n, item) => n + (item.result?.outputs.length ?? 0), 0);
  const toolbar = items.length > 1 || filtered || selecting ? <div className="space-y-1.5 border-b px-3 py-2 text-xs" data-testid="queue-tools">
    <div className="flex flex-wrap items-center gap-1">
      {QUEUE_VIEWS.map(key => <Button key={key} data-testid={"queue-filter-" + key} size="xs" variant={key === filter ? "secondary" : "ghost"}
        aria-pressed={key === filter} className="tabular-nums" onClick={() => { setFilter(key); setReason("all"); setChecked(new Set()); }}>
        {views[key]} {counts[key]}</Button>)}
      <div className="ml-auto flex items-center gap-1">
        {(items.length >= 8 || query) && <label className="relative">
          <Search className="pointer-events-none absolute left-2 top-1.5 size-3.5 text-muted-foreground" />
          <Input type="search" className="h-7 w-40 pl-7 text-xs md:text-xs" data-testid="queue-search"
            aria-label={t("bulk.search")} title={t("bulk.search")} placeholder={t("bulk.searchHint")}
            value={query} onChange={e => { setQuery(e.target.value); setChecked(new Set()); }} />
        </label>}
        <Button size="xs" variant="outline" aria-pressed={selecting} data-testid="queue-multi"
          onClick={() => { setChecked(new Set()); setSelecting(!selecting); }}>{t(selecting ? "bulk.close" : "bulk.select")}</Button>
      </div>
    </div>
    {filter === "attention" && <div className="flex flex-wrap gap-1">
      <Button variant={reason === "all" ? "secondary" : "ghost"} size="xs" onClick={() => { setReason("all"); setChecked(new Set()); }}>{t("bulk.all")}</Button>
      {[...reasons].map(([key, amount]) => <Button key={key} size="xs" variant={reason === key ? "secondary" : "ghost"} onClick={() => { setReason(key); setChecked(new Set()); }}>{t(ITEM_STATUS_LABELS[key])} {amount}</Button>)}
    </div>}
    {selecting && <div className="flex flex-wrap items-center gap-1.5 text-xs">
      <label className="flex items-center gap-2"><Checkbox data-testid="queue-all-visible" disabled={!visible.length}
        checked={!!visible.length && multi.chosen.length === visible.length ? true : multi.chosen.length ? "indeterminate" : false}
        onCheckedChange={on => setChecked(new Set(on ? visible.map(i => i.id) : []))} />
        {t("bulk.chosen", { chosen: multi.chosen.length, shown: visible.length })}</label>
      <Button variant="outline" size="xs" data-testid="queue-start-selected" disabled={working || disabled || !multi.start.length || (single && multi.start.length > 1)}
        onClick={() => start(multi.start)}>{t("bulk.start", { amount: multi.start.length })}</Button>
      {!!multi.retry.length && <Button variant="outline" size="xs" data-testid="queue-retry-selected" disabled={working || disabled}
        onClick={() => void run(() => controller.retry(multi.retry.map(i => i.id)))}>{t("bulk.retry", { amount: multi.retry.length })}</Button>}
      {!!multi.cancel.length && <Button variant="outline" size="xs" disabled={working} onClick={() => cancel(multi.cancel)}>{t("bulk.stop", { amount: multi.cancel.length })}</Button>}
      <Button variant="ghost" size="xs" data-testid="queue-remove-selected" disabled={working || !multi.remove.length}
        onClick={() => { setRemoveCount(multi.remove.length); setRemove(multi.remove); }}>{t("bulk.remove", { amount: multi.remove.length })}</Button>
      {single && multi.start.length > 1 && <span className="w-full text-muted-foreground">{t("limit.single")}</span>}
      {!!kept && <span className="w-full text-muted-foreground">{t("bulk.kept", { amount: kept })}</span>}
    </div>}
    {filtered && <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
      {t("bulk.scope", { shown: visible.length, total: items.length })}
      <Button variant="ghost" size="xs" onClick={clear}>{t("bulk.reset")}</Button>
    </div>}
    <ConfirmDialog open={!!remove} onOpenChange={value => { if (!value) setRemove(null); }}
      title={t("bulk.remove", { amount: removeCount })} description={t("bulk.removeHint")} cancelText={t("bulk.cancel")} confirmText={t("bulk.confirm")}
      onConfirm={() => { if (remove) { const ids = remove; setRemove(null); void run(() => controller.remove(ids)); } }} />
  </div> : null;
  return { visible, toolbar, filtered, checked, select: selecting ? select : undefined };
}
