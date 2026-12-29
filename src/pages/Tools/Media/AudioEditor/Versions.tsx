import { useState } from "react";
import { useTranslation } from "react-i18next";
import { History, Trash2 } from "lucide-react";
import { MAX_AUDIO_VERSIONS, type AudioVersion, type Draft, type EditorApi } from "@/audio-editor/contract";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";
import { showToast } from "@/utils/toast";

export function Versions({ draft, locked, stop, restore }: {
  draft: Draft; locked: boolean; stop: () => void;
  restore: (state: Awaited<ReturnType<EditorApi["restoreVersion"]>>) => void;
}) {
  const { t, i18n } = useTranslation("recorder");
  const api = window.audioEditor!;
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [items, setItems] = useState<AudioVersion[]>([]);
  const [pending, setPending] = useState(false);
  const [ask, setAsk] = useState<{ item: AudioVersion; remove: boolean } | null>(null);
  const source = { id: draft.id, track: draft.track };
  const run = async (work: () => Promise<void>) => {
    if (pending || locked) return;
    setPending(true);
    try { await work(); } catch { showToast(t("versions.failed"), "error"); }
    finally { setPending(false); }
  };
  const create = () => run(async () => {
    if (!name.trim() || items.length >= MAX_AUDIO_VERSIONS) return;
    const item = await api.createVersion({ ...draft, name: name.trim() });
    setItems(previous => [item, ...previous]);
    setName("");
  });
  return <Popover open={open} onOpenChange={value => {
    if (pending) return;
    setOpen(value); setAsk(null);
    if (value) { stop(); void run(async () => setItems(await api.versions(source))); }
  }}>
    <PopoverTrigger asChild>
      <Button variant="outline" size="sm" data-testid="audio-versions" disabled={locked}><History />{t("versions.title")}</Button>
    </PopoverTrigger>
    <PopoverContent align="end" className="w-[min(24rem,90vw)] space-y-3 p-3 text-xs" onKeyDown={e => e.stopPropagation()}>
      <p className="text-muted-foreground">{t("versions.hint", { limit: MAX_AUDIO_VERSIONS })}</p>
      {ask ? <div className="space-y-2">
        <p className="break-words">{t(ask.remove ? "versions.deleteConfirm" : "versions.restoreConfirm", { name: ask.item.name })}</p>
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => setAsk(null)}>{t("monitor.cancel")}</Button>
          <Button size="sm" data-testid="version-confirm" disabled={pending || locked} variant={ask.remove ? "destructive" : "default"}
            onClick={() => void run(async () => {
              const ref = { ...source, version: ask.item.id };
              if (ask.remove) { await api.removeVersion(ref); setItems(list => list.filter(v => v.id !== ref.version)); }
              else { restore(await api.restoreVersion(ref)); setOpen(false); }
              setAsk(null);
            })}>{t(ask.remove ? "versions.remove" : "versions.restore")}</Button>
        </div>
      </div> : <>
        <div className="flex gap-2">
          <Input value={name} disabled={pending} data-testid="version-name" className="h-8 min-w-0 flex-1 text-xs" maxLength={60}
            aria-label={t("versions.name")} placeholder={t("versions.name")} onChange={e => setName(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void create(); }} />
          <Button size="sm" data-testid="version-create" disabled={!name.trim() || pending || items.length >= MAX_AUDIO_VERSIONS} onClick={() => void create()}>{t("monitor.save")}</Button>
        </div>
        <div className="max-h-60 space-y-1 overflow-auto">
          {items.map(item => <div key={item.id} className="flex items-center gap-2 rounded-md p-1.5 hover:bg-muted">
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium" title={item.name}>{item.name}</p>
              <p className="text-muted-foreground">{new Date(item.at).toLocaleString(i18n.language)}{item.captions && " · " + t("versions.text")}</p>
            </div>
            <Button size="sm" variant="outline" data-testid="version-restore" disabled={pending} onClick={() => setAsk({ item, remove: false })}>{t("versions.restore")}</Button>
            <StudioIconButton label={t("versions.remove")} disabled={pending} onClick={() => setAsk({ item, remove: true })}><Trash2 /></StudioIconButton>
          </div>)}
        </div>
      </>}
    </PopoverContent>
  </Popover>;
}
