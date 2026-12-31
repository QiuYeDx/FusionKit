import { useTranslation } from "react-i18next";
import { Keyboard, RotateCcw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CAPTION_KEYS, type CaptionAction, type CaptionKeyChange } from "@/realtime-subtitles/shortcuts";
import type { RealtimeStatus } from "@/realtime-subtitles/contract";
import { realtimeErrorCodeOf, type RealtimeController } from "@/services/realtime-subtitles/controller";
import { useRealtimeSubtitlesPreferences } from "@/store/tools/realtime-subtitles/useRealtimeSubtitlesPreferences";
import { showToast } from "@/utils/toast";
import { ShortcutField } from "../../Media/AudioRecorder/ShortcutField";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ToolSwitchRow } from "../../_shared/ui/ToolSwitchRow";
import { ERROR_LABELS } from "./labels";

const labels = {
  start: "session.start", pause: "keys.pause", stop: "session.stop", save: "records.save",
  export: "cues.export", visible: "keys.visible", lock: "keys.lock",
} as const satisfies Record<CaptionAction, string>;

export function CaptionKeys({ status, controller }: { status: RealtimeStatus | null; controller: RealtimeController }) {
  const { t } = useTranslation("realtime");
  const { quickStart, set } = useRealtimeSubtitlesPreferences();
  const keys = status?.shortcuts;
  const update = (request: CaptionKeyChange) => {
    void controller.call("changeShortcut", request).catch(error => showToast(t(ERROR_LABELS[realtimeErrorCodeOf(error)]), "error"));
  };
  const conflict = CAPTION_KEYS.some(action => keys?.bindings[action].status === "unavailable");
  return <Dialog>
    <DialogTrigger asChild>
      <Button type="button" size="sm" variant="ghost" data-testid="realtime-keys" className="-my-1 -mr-1.5 h-7 gap-1.5 px-2 text-xs font-normal">
        {conflict ? <TriangleAlert aria-label={t("keys.conflict")} className="size-3.5 text-amber-600 dark:text-amber-400" /> : <Keyboard aria-hidden className="size-3.5" />}
        {t("keys.title")}
      </Button>
    </DialogTrigger>
    <DialogContent data-testid="realtime-keys-dialog" className="max-h-[88vh] gap-3 overflow-y-auto sm:max-w-md"
      onEscapeKeyDown={event => { if (document.activeElement?.matches('[data-capturing="true"]')) event.preventDefault(); }}>
      <DialogHeader>
        <DialogTitle>{t("keys.title")}</DialogTitle>
        <DialogDescription className="text-xs leading-5">{t("keys.enabled_hint")}</DialogDescription>
      </DialogHeader>
      <ToolSwitchRow label={t("keys.enable")} testId="realtime-keys-enabled"
        checked={keys?.enabled ?? false} disabled={!keys} onCheckedChange={enabled => update({ kind: "enabled", enabled })} />
      <ToolSwitchRow label={t("keys.quick")} hint={t("keys.quick_hint")} testId="realtime-keys-quick"
        checked={quickStart} disabled={!keys?.enabled} onCheckedChange={value => set({ quickStart: value })} />
      <ul className="space-y-1.5 border-y py-3" aria-label={t("keys.title")}>
        {CAPTION_KEYS.map(action => <li key={action}>
          <ShortcutField testId={"realtime-key-" + action} label={t(labels[action])}
            binding={keys?.bindings[action] ?? null} enabled={keys?.enabled}
            hold={hold => update({ kind: "hold", hold })}
            change={accelerator => update({ kind: "bind", action, accelerator })} />
        </li>)}
      </ul>
      <p className="text-[11px] leading-5 text-muted-foreground">{t("keys.scope")}</p>
      <Button type="button" size="sm" variant="ghost" className="-ml-2 h-7 justify-self-start text-xs" data-testid="realtime-keys-reset"
        onClick={() => update({ kind: "reset" })}><RotateCcw className="size-3.5" />{t("keys.reset")}</Button>
    </DialogContent>
  </Dialog>;
}
