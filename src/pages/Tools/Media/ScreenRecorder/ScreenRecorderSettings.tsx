import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Gamepad2, Keyboard, RotateCcw, Settings2 } from "lucide-react";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { MorphTooltip } from "@/components/qiuye-ui/morph-tooltip";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { COUNTDOWNS, FRAME_RATES, QUALITIES, RESOLUTIONS, STOP_AFTER, type Countdown, type FrameRate, isRecordingKey, type InputDevice, type ScreenSnapshot, type StopAfter } from "@/screen-recorder/contract";
import { screenErrorCodeOf, type ScreenRecorderController } from "@/services/screen-recorder/controller";
import { useScreenChoice, useScreenRecorderPreferences } from "@/store/tools/media/useScreenRecorderPreferences";
import { showToast } from "@/utils/toast";
import { ToolConfigDivider } from "../../_shared/ui/ToolConfigDivider";
import { ToolConfigPanel } from "../../_shared/ui/ToolConfigPanel";
import { ToolField } from "../../_shared/ui/ToolField";
import { ToolOutputPathPicker } from "../../_shared/ui/ToolOutputPathPicker";
import { ToolRadioButtonGroup } from "../../_shared/ui/ToolRadioButtonGroup";
import { ToolSwitchRow } from "../../_shared/ui/ToolSwitchRow";
import { ShortcutField } from "../AudioRecorder/ShortcutField";
import { ERROR_LABELS, isMac, isWindows, QUALITY_LABELS, RESOLUTION_LABELS } from "./labels";

/** The settings of the next recording; one that runs keeps those it began with. */
export function ScreenRecorderSettings({ snapshot, controller }: { snapshot: ScreenSnapshot | null; controller: ScreenRecorderController }) {
  const { t } = useTranslation("screen");
  const preferences = useScreenRecorderPreferences();
  const { set } = preferences;
  const idle = snapshot?.phase === "idle";
  const locked = !!snapshot && !idle;
  const [devices, setDevices] = useState<InputDevice[]>([]);
  const failed = useCallback((error: unknown) => showToast(t(ERROR_LABELS[screenErrorCodeOf(error)]), "error"), [t]);
  const list = useCallback(() => { controller.call("listMicrophones", {}).then(setDevices, () => undefined); }, [controller]);
  // Only once a microphone is wanted: the list opens a hidden page.
  useEffect(() => { if (preferences.microphone && idle) list(); }, [preferences.microphone, idle, list]);
  const missing = preferences.microphoneId !== "default" && !devices.some(device => device.id === preferences.microphoneId);
  const directory = snapshot?.outputDirectory;

  return <div data-testid="screen-settings" data-locked={locked || undefined}>
    <ToolConfigPanel icon={Settings2} title={t("settings.title")}>
      <ToolSwitchRow id="screen-system-sound" testId="screen-system-sound" label={t("settings.system_sound")} hint={t("settings.system_sound_hint")}
        checked={preferences.systemSound} disabled={locked} onCheckedChange={systemSound => set({ systemSound })} />
      <div>
        <ToolSwitchRow id="screen-microphone" testId="screen-microphone" label={t("settings.microphone")} hint={t("settings.microphone_hint")}
          checked={preferences.microphone} disabled={locked} onCheckedChange={microphone => set({ microphone })} />
        {/* The region clips; the extra room keeps the focus ring whole. */}
        <DialogTransition transitionKey={preferences.microphone ? "devices" : ""} className="-mx-1 -mb-1" stageClassName="px-1 pt-2 pb-1">{preferences.microphone ? (
          <Select value={preferences.microphoneId} disabled={locked} onValueChange={microphoneId => set({ microphoneId })} onOpenChange={open => { if (open) list(); }}>
            <SelectTrigger data-testid="screen-microphone-device" aria-label={t("settings.microphone_device")} className="h-8 w-full text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="default">{t("settings.microphone_default")}</SelectItem>
              {devices.map((device, index) => <SelectItem key={device.id} value={device.id}>{device.label || t("settings.microphone_unnamed", { number: index + 1 })}</SelectItem>)}
              {missing && <SelectItem value={preferences.microphoneId} disabled>{t("settings.microphone_gone")}</SelectItem>}
            </SelectContent>
          </Select>
        ) : null}</DialogTransition>
      </div>

      <ToolConfigDivider />
      <ToolField label={t("settings.resolution")} hint={t("settings.resolution_hint")}>
        <ToolRadioButtonGroup value={preferences.resolution} ariaLabel={t("settings.resolution")} disabled={locked} onValueChange={resolution => set({ resolution })}
          options={RESOLUTIONS.map(value => ({ value, label: t(RESOLUTION_LABELS[value]), testId: "screen-resolution-" + value }))} />
      </ToolField>
      <ToolField label={t("settings.fps")}>
        <ToolRadioButtonGroup value={String(preferences.fps)} ariaLabel={t("settings.fps")} disabled={locked} onValueChange={value => set({ fps: Number(value) as FrameRate })}
          options={FRAME_RATES.map(value => ({ value: String(value), label: String(value), testId: "screen-fps-" + value }))} />
      </ToolField>
      <ToolField label={t("settings.quality")} hint={t("settings.quality_hint")}>
        <ToolRadioButtonGroup value={preferences.quality} ariaLabel={t("settings.quality")} disabled={locked} onValueChange={quality => set({ quality })}
          options={QUALITIES.map(value => ({ value, label: t(QUALITY_LABELS[value]), testId: "screen-quality-" + value }))} />
      </ToolField>
      <ToolField label={t("settings.output")} action={directory && !directory.isDefault ? <MorphTooltip content={t("settings.output_reset")}>
        <Button type="button" variant="ghost" size="icon-sm" className="-my-2 size-6" data-testid="screen-output-reset" aria-label={t("settings.output_reset")} onClick={() => { controller.call("resetOutputDirectory", {}).catch(failed); }}><RotateCcw className="size-3" /></Button>
      </MorphTooltip> : undefined}>
        <ToolOutputPathPicker value={directory?.displayName ?? ""} placeholder={t("settings.output")} selectLabel={t("settings.output_select")} disabled={!snapshot}
          onSelect={() => { controller.call("pickOutputDirectory", {}).catch(failed); }} />
      </ToolField>

      <ToolConfigDivider />
      <ToolField label={t("settings.countdown")}>
        <ToolRadioButtonGroup value={String(preferences.countdown)} ariaLabel={t("settings.countdown")} disabled={locked} onValueChange={value => set({ countdown: Number(value) as Countdown })}
          options={COUNTDOWNS.map(value => ({ value: String(value), label: value ? t("settings.seconds", { value }) : t("settings.countdown_none"), testId: "screen-countdown-" + value }))} />
      </ToolField>
      <ToolField label={t("settings.stop_after")} hint={t("settings.stop_after_hint")} htmlFor="screen-stop-after">
        <Select value={String(preferences.stopAfter)} disabled={locked} onValueChange={value => set({ stopAfter: Number(value) as StopAfter })}>
          <SelectTrigger id="screen-stop-after" data-testid="screen-stop-after" className="h-8 w-full text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>{STOP_AFTER.map(value => <SelectItem key={value} value={String(value)}>{value ? t("settings.minutes", { value }) : t("settings.stop_after_never")}</SelectItem>)}</SelectContent>
        </Select>
      </ToolField>
      <ToolSwitchRow id="screen-controls" testId="screen-controls" label={t("settings.controls")} hint={t(isMac() ? "settings.controls_hint_mac" : "settings.controls_hint")}
        checked={preferences.controls} disabled={locked} onCheckedChange={controls => set({ controls })} />
      <ToolSwitchRow id="screen-minimize" testId="screen-minimize" label={t("settings.minimize")} hint={t("settings.minimize_hint")}
        checked={preferences.minimize} disabled={locked} onCheckedChange={minimize => set({ minimize })} />
      {locked && <p className="text-[11px] leading-relaxed text-muted-foreground">{t("settings.locked")}</p>}
    </ToolConfigPanel>
    <StartShortcuts snapshot={snapshot} />
    <GamesPanel />
  </div>;
}

function StartShortcuts({ snapshot }: { snapshot: ScreenSnapshot | null }) {
  const { t } = useTranslation("screen");
  const { startKey, regionKey, set } = useScreenRecorderPreferences();
  const change = (action: "start" | "region", accelerator: string | null) => {
    if (accelerator && isRecordingKey(accelerator)) showToast(t("shortcuts.key_taken"), "error");
    else if (accelerator && accelerator === (action === "start" ? regionKey : startKey)) showToast(t("shortcuts.duplicate"), "error");
    else set(action === "start" ? { startKey: accelerator } : { regionKey: accelerator });
  };
  return <div data-testid="screen-shortcuts" className="mt-3"><ToolConfigPanel icon={Keyboard} title={t("shortcuts.title")}>
    {(["start", "region"] as const).map(action => {
      const accelerator = action === "start" ? startKey : regionKey;
      const known = snapshot?.shortcuts[action];
      const status = !accelerator || known?.accelerator !== accelerator ? "inactive" : known.active ? "active" : "unavailable";
      return <div key={action} className="flex flex-col gap-1.5">
        <ShortcutField testId={`screen-${action}-key`} label={t(action === "start" ? "shortcuts.direct" : "shortcuts.region")}
          binding={{ accelerator, status }} hold={typingKey => useScreenChoice.setState({ typingKey })} change={key => change(action, key)} />
        <p className="text-[11px] leading-relaxed text-muted-foreground">{t(action === "start" ? "shortcuts.direct_hint" : "shortcuts.region_hint")}</p>
      </div>;
    })}
  </ToolConfigPanel></div>;
}

function GamesPanel() {
  const { t } = useTranslation("screen");
  const tips = [isWindows() && t("games.tip_borderless"), t("games.tip_settings"), t("games.tip_protected"), t("games.tip_hdr")].filter(Boolean);
  return <div data-testid="screen-games" className="mt-3"><ToolConfigPanel icon={Gamepad2} title={t("games.title")}>
    <ul className="flex list-disc flex-col gap-1.5 pl-4 text-[11px] leading-relaxed text-muted-foreground marker:text-muted-foreground/50">{tips.map(tip => <li key={String(tip)}>{tip}</li>)}</ul>
  </ToolConfigPanel></div>;
}
