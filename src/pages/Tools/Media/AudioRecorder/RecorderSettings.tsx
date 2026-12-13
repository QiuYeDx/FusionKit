import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AudioLines, RotateCcw, Settings2 } from "lucide-react";
import { BITRATES_KBPS, RECORDING_FORMATS, isLossyFormat, type BitrateKbps, type RecorderPhase, type RecorderSnapshot } from "@/audio-recorder/contract";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { recorderErrorCodeOf, type RecorderController } from "@/services/audio-recorder/controller";
import { useAudioRecorderPreferences } from "@/store/tools/media/useAudioRecorderPreferences";
import { showToast } from "@/utils/toast";
import { ToolConfigPanel } from "../../_shared/ui/ToolConfigPanel";
import { ToolField } from "../../_shared/ui/ToolField";
import { ToolOutputPathPicker } from "../../_shared/ui/ToolOutputPathPicker";
import { ToolRadioButtonGroup } from "../../_shared/ui/ToolRadioButtonGroup";
import { ToolSwitchRow } from "../../_shared/ui/ToolSwitchRow";
import { ERROR_LABELS, FORMAT_HINT_LABELS, RECORDING_FORMAT_SHORT_NAMES } from "./labels";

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
  const locked = phase !== "idle";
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
        <ToolField label={t("settings.source_label")} hint={t("settings.source_hint")}>
          <div data-testid="recorder-source" className="flex h-8 items-center gap-2 rounded-smooth-lg border bg-muted/40 px-2.5 text-xs">
            <AudioLines aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate">{t("settings.source_value")}</span>
          </div>
        </ToolField>

        <ToolField label={t("settings.format_label")}>
          <ToolRadioButtonGroup
            value={preferences.format}
            ariaLabel={t("settings.format_label")}
            disabled={locked}
            options={RECORDING_FORMATS.map(value => ({ value, label: RECORDING_FORMAT_SHORT_NAMES[value], testId: `recorder-format-${value}` }))}
            onValueChange={preferences.setFormat}
          />
          <p data-testid="recorder-format-hint" className={HINT}>{t(FORMAT_HINT_LABELS[preferences.format])}</p>
        </ToolField>

        {lossy ? (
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
        ) : null}

        <ToolField
          label={t("settings.output_label")}
          action={directory && !directory.isDefault ? (
            <Tooltip delayDuration={350}>
              <TooltipTrigger asChild>
                <Button data-testid="recorder-output-reset" type="button" variant="ghost" size="icon-sm" className="-my-1.5 size-6" aria-label={t("settings.output_reset")} onClick={resetDirectory}>
                  <RotateCcw className="size-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent sideOffset={6}>{t("settings.output_reset")}</TooltipContent>
            </Tooltip>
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

        <ToolSwitchRow
          id="recorder-exclude-own"
          testId="recorder-exclude-own"
          label={t("settings.exclude_own")}
          hint={t("settings.exclude_own_hint")}
          checked={preferences.excludeOwnAudio}
          disabled={locked}
          onCheckedChange={preferences.setExcludeOwnAudio}
        />
        <ToolSwitchRow
          id="recorder-prevent-sleep"
          testId="recorder-prevent-sleep"
          label={t("settings.prevent_sleep")}
          hint={t("settings.prevent_sleep_hint")}
          checked={preferences.preventSleep}
          disabled={locked}
          onCheckedChange={preferences.setPreventSleep}
        />
        {locked ? <p data-testid="recorder-settings-locked" className={HINT}>{t("settings.locked")}</p> : null}
      </ToolConfigPanel>
    </div>
  );
}
