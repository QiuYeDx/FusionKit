import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Mic, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MorphTooltip } from "@/components/qiuye-ui/morph-tooltip";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { CAPTURE_KINDS, type RealtimeStatus } from "@/realtime-subtitles/contract";
import { inputDeviceSchema, type InputDevice } from "@/audio-recorder/contract";
import type { RealtimeController } from "@/services/realtime-subtitles/controller";
import { useRealtimeSubtitlesPreferences } from "@/store/tools/realtime-subtitles/useRealtimeSubtitlesPreferences";
import { ToolField } from "../../_shared/ui/ToolField";
import { ToolRadioButtonGroup } from "../../_shared/ui/ToolRadioButtonGroup";

export const AUDIO_LABELS = { system: "audio.system", microphone: "audio.microphone", both: "audio.both" } as const;

/** Opening the settings does not list devices or request permission. Only a confirmed start opens an input. */
export function AudioSelection({ controller, status, locked }: { controller: RealtimeController; status: RealtimeStatus | null; locked: boolean }) {
  const { t } = useTranslation("realtime");
  const { capture, inputId, set } = useRealtimeSubtitlesPreferences();
  const [inputs, setInputs] = useState<InputDevice[]>([]);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState(false);
  const active = locked && status?.session ? status.session.capture : capture;
  const refresh = async () => {
    setLoading(true);
    try {
      const found = inputDeviceSchema.array().max(256).parse(await controller.call("listInputs", {}));
      setInputs(found.filter(input => input.id !== "default" && input.id !== "communications"));
      setProblem(found.length === 0);
    } catch { setProblem(true); }
    finally { setLoading(false); }
  };
  return <div className="space-y-2">
    <ToolField label={t("audio.title")} hint={t("audio.hint")}>
      <ToolRadioButtonGroup value={active} ariaLabel={t("audio.title")} disabled={locked || loading}
        onValueChange={value => set({ capture: value })} options={CAPTURE_KINDS.map(value => ({
          value, label: t(AUDIO_LABELS[value]), testId: "realtime-audio-" + value,
        }))} />
    </ToolField>
    <DialogTransition transitionKey={active === "system" ? "" : "device"}>
      {active !== "system" && <div className="space-y-1.5">
        {locked ? <p className="flex items-center gap-1 text-xs"><Mic className="size-3.5 shrink-0" /><span className="truncate">{status?.session?.inputLabel || t("audio.default")}</span></p> :
          <div className="flex min-w-0 items-center gap-1">
            <Select value={inputId} onValueChange={id => set({ inputId: id })} disabled={loading}>
              <SelectTrigger className="h-8 min-w-0 flex-1 text-xs" aria-label={t("audio.microphone")} data-testid="realtime-input"><SelectValue placeholder={t("audio.device")} /></SelectTrigger>
              <SelectContent>
                <SelectItem value="default">{t("audio.default")}</SelectItem>
                {inputId !== "default" && !inputs.some(device => device.id === inputId) && <SelectItem value={inputId} disabled>{t("audio.selected")}</SelectItem>}
                {inputs.map((device, i) => <SelectItem key={device.id} value={device.id}>{device.label || t("audio.device") + " " + (i + 1)}</SelectItem>)}
              </SelectContent>
            </Select>
            <MorphTooltip content={t("audio.list")}><Button type="button" variant="outline" size="icon-sm" disabled={loading} onClick={() => void refresh()} data-testid="realtime-list-inputs" aria-label={t("audio.list")}><RefreshCw className={loading ? "animate-spin" : ""} /></Button></MorphTooltip>
          </div>}
        {problem && !locked && <p className="text-xs leading-5 text-destructive">{t("audio.no_device")}</p>}
        <p className="text-[11px] leading-4 text-muted-foreground">{t(active === "both" ? "audio.both_hint" : "audio.mic_hint")}</p>
      </div>}
    </DialogTransition>
  </div>;
}
