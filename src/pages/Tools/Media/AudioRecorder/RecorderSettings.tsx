import { useState } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw, Settings2 } from "lucide-react";
import {
  BITRATES_KBPS, MAX_DURATION_MINUTES, PART_MINUTES, type PartMinutes, RECORDING_FORMATS, SILENCE_STOP_SECONDS, isLossyFormat,
  type BitrateKbps, type MaxDurationMinutes, type RecorderPhase, type RecorderSnapshot, type SilenceStopSeconds,
} from "@/audio-recorder/contract";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MorphTooltip } from "@/components/qiuye-ui/morph-tooltip";
import { recorderErrorCodeOf, type RecorderController } from "@/services/audio-recorder/controller";
import { useAudioRecorderPreferences } from "@/store/tools/media/useAudioRecorderPreferences";
import { showToast } from "@/utils/toast";
import { ToolConfigDivider } from "../../_shared/ui/ToolConfigDivider";
import { ToolConfigPanel } from "../../_shared/ui/ToolConfigPanel";
import { ToolField } from "../../_shared/ui/ToolField";
import { ToolOutputPathPicker } from "../../_shared/ui/ToolOutputPathPicker";
import { ToolRadioButtonGroup } from "../../_shared/ui/ToolRadioButtonGroup";
import { ToolSwitchRow } from "../../_shared/ui/ToolSwitchRow";
import { ERROR_LABELS, FORMAT_HINT_LABELS, isMacRecorder, RECORDING_FORMAT_SHORT_NAMES } from "./labels";

const NEVER = "never";
const HINT = "text-[11px] leading-relaxed text-muted-foreground";

/**
 * The settings of the next recording. A recording that runs keeps the settings it started with, so
 * the controls are read-only meanwhile and say so; the folder can still be changed, as it only
 * decides where the next file goes.
 */
export function RecorderSettings({ snapshot, phase, controller }: { snapshot: RecorderSnapshot | null; phase: RecorderPhase; controller: RecorderController }) {
  const { t } = useTranslation("recorder");
  const preferences = useAudioRecorderPreferences();
  const [pickingDirectory, setPickingDirectory] = useState(false);
  const mac = isMacRecorder();
  const locked = phase !== "idle" || !!snapshot?.testingInput;
  const input = phase === "idle" ? preferences.inputMode : snapshot?.inputLabel !== undefined;
  const dual = phase === "idle" ? preferences.dual : !!snapshot?.mix;
  const lossy = isLossyFormat(preferences.format);

  const failed = (error: unknown) => showToast(t(ERROR_LABELS[recorderErrorCodeOf(error)]), "error");
  const pickDirectory = async () => {
    if (pickingDirectory) return;
    setPickingDirectory(true);
    try { await controller.pickOutputDirectory(); } catch (error) { failed(error); } finally { setPickingDirectory(false); }
  };
  const resetDirectory = () => { controller.resetOutputDirectory().catch(failed); };
  const directory = snapshot?.outputDirectory;

  return (
    <div data-testid="recorder-settings" data-locked={locked || undefined}>
      <ToolConfigPanel icon={Settings2} title={t("settings.title")}>
        <div>
          <ToolField label={t("settings.format_label")}>
            <ToolRadioButtonGroup
              value={preferences.format}
              ariaLabel={t("settings.format_label")}
              disabled={locked}
              options={(window.audioRecorder?.formats ?? RECORDING_FORMATS).map(value => ({ value, label: RECORDING_FORMAT_SHORT_NAMES[value], testId: `recorder-format-${value}` }))}
              onValueChange={preferences.setFormat}
            />
            <p data-testid="recorder-format-hint" className={HINT}>{t(FORMAT_HINT_LABELS[preferences.format])}</p>
          </ToolField>
          {/* The region clips; the extra room keeps the focus ring whole. */}
          <DialogTransition transitionKey="quality" className="-mx-1 -mb-1" stageClassName="px-1 pt-4 pb-1">{lossy ? (
            <ToolField label={t("settings.quality_label")} htmlFor="recorder-quality">
              <Select
                value={String(preferences.bitrateKbps)}
                disabled={locked}
                onValueChange={value => preferences.setBitrate(Number(value) as BitrateKbps)}
              >
                <SelectTrigger id="recorder-quality" data-testid="recorder-quality" className="h-8 w-full text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {BITRATES_KBPS.map(kbps => <SelectItem key={kbps} value={String(kbps)}>{t("settings.quality_option", { kbps })}</SelectItem>)}
                </SelectContent>
              </Select>
            </ToolField>
          ) : null}</DialogTransition>
        </div>

        <ToolField label={t("settings.channels_label")} hint={t("settings.channels_hint")}>
          <ToolRadioButtonGroup
            value={!dual && preferences.channels === 1 ? "mono" : "stereo"}
            ariaLabel={t("settings.channels_label")}
            disabled={locked || dual}
            options={[{ value: "stereo", label: t("spec.stereo"), testId: "recorder-channels-stereo" }, { value: "mono", label: t("spec.mono"), testId: "recorder-channels-mono" }]}
            onValueChange={value => preferences.setChannels(value === "mono" ? 1 : 2)}
          />
        </ToolField>

        <ToolField
          label={t("settings.output_label")}
          action={directory && !directory.isDefault ? (
            <MorphTooltip content={t("settings.output_reset")}>
              <Button data-testid="recorder-output-reset" type="button" variant="ghost" size="icon-sm" className="-my-2 size-6" aria-label={t("settings.output_reset")} onClick={resetDirectory}>
                <RotateCcw className="size-3" />
              </Button>
            </MorphTooltip>
          ) : undefined}
        >
          <ToolOutputPathPicker
            value={directory?.displayName ?? ""}
            placeholder={t("settings.output_label")}
            selectLabel={t("settings.output_select")}
            disabled={pickingDirectory || !snapshot}
            onSelect={() => void pickDirectory()}
          />
        </ToolField>

        <ToolConfigDivider />
        <ToolSwitchRow
          id="recorder-start-on-sound"
          testId="recorder-start-on-sound"
          label={t("settings.start_on_sound")}
          hint={t("settings.start_on_sound_hint")}
          checked={preferences.startOnSound}
          disabled={locked}
          onCheckedChange={preferences.setStartOnSound}
        />
        <div className="grid grid-cols-2 gap-3">
          <ToolField label={t("settings.silence_stop_label")} hint={t("settings.silence_stop_hint")} htmlFor="recorder-silence-stop">
            <Select
              value={preferences.silenceStopSec === null ? NEVER : String(preferences.silenceStopSec)}
              disabled={locked}
              onValueChange={value => preferences.setSilenceStop(value === NEVER ? null : Number(value) as SilenceStopSeconds)}
            >
              <SelectTrigger id="recorder-silence-stop" data-testid="recorder-silence-stop" className="h-8 w-full text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NEVER}>{t("settings.never")}</SelectItem>
                {SILENCE_STOP_SECONDS.map(seconds => (
                  <SelectItem key={seconds} value={String(seconds)}>{seconds < 60 ? t("settings.seconds", { value: seconds }) : t("settings.minutes", { value: seconds / 60 })}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </ToolField>
          <ToolField label={t("settings.max_duration_label")} hint={t("settings.max_duration_hint")} htmlFor="recorder-max-duration">
            <Select
              value={preferences.maxDurationMin === null ? NEVER : String(preferences.maxDurationMin)}
              disabled={locked}
              onValueChange={value => preferences.setMaxDuration(value === NEVER ? null : Number(value) as MaxDurationMinutes)}
            >
              <SelectTrigger id="recorder-max-duration" data-testid="recorder-max-duration" className="h-8 w-full text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NEVER}>{t("settings.unlimited")}</SelectItem>
                {MAX_DURATION_MINUTES.map(minutes => <SelectItem key={minutes} value={String(minutes)}>{t("settings.minutes", { value: minutes })}</SelectItem>)}
              </SelectContent>
            </Select>
          </ToolField>
        </div>

        <ToolConfigDivider />
        <ToolField label={t("volumes.title")} hint={t("volumes.hint")} htmlFor="recorder-parts">
          <Select value={String(preferences.partMinutes ?? NEVER)} disabled={locked}
            onValueChange={value => preferences.setPartMinutes(value === NEVER ? undefined : +value as PartMinutes)}>
            <SelectTrigger id="recorder-parts" data-testid="recorder-parts" className="h-8 w-full text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NEVER}>{t("volumes.single")}</SelectItem>
              {PART_MINUTES.map(value => <SelectItem key={value} value={String(value)}>{t("settings.minutes", { value })}</SelectItem>)}
            </SelectContent>
          </Select>
        </ToolField>
        {/* Windows leaves FusionKit out of the capture; macOS cannot, so there FusionKit itself goes quiet while it records. */}
        {(!input || dual) && <ToolSwitchRow
          id="recorder-exclude-own"
          testId="recorder-exclude-own"
          label={mac ? t("settings.mute_own") : t("settings.exclude_own")}
          hint={mac ? t("settings.mute_own_hint") : t("settings.exclude_own_hint")}
          checked={preferences.excludeOwnAudio}
          disabled={locked}
          onCheckedChange={preferences.setExcludeOwnAudio}
        />}
        <ToolSwitchRow
          id="recorder-prevent-sleep"
          testId="recorder-prevent-sleep"
          label={t("settings.prevent_sleep")}
          hint={t("settings.prevent_sleep_hint")}
          checked={preferences.preventSleep}
          disabled={locked}
          onCheckedChange={preferences.setPreventSleep}
        />
        {locked && !snapshot?.testingInput ? <p data-testid="recorder-settings-locked" className={HINT}>{t("settings.locked")}</p> : null}
      </ToolConfigPanel>
    </div>
  );
}
