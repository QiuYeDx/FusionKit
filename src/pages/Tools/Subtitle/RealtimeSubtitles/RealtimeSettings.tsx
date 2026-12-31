import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound, Palette, RotateCcw, Settings2, SlidersHorizontal, Subtitles } from "lucide-react";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { SPEAKER_MARKS, DISPLAY_MODES, LIMITS, OVERLAY_FONT, SCENES, SENTENCE_SILENCES, type OverlayStyle, type RealtimeStatus, type SentenceSilence, type TranslationEngine } from "@/realtime-subtitles/contract";
import { GLOSSARY_MAX_CHARACTERS, parseGlossary } from "@/realtime-subtitles/glossary";
import { SPEECH_LANGUAGES, TARGET_LANGUAGES, type SpeechLanguage, type TargetLanguage } from "@/realtime-subtitles/languages";
import { MT_MODELS } from "@/realtime-subtitles/pricing";
import type { RealtimeController } from "@/services/realtime-subtitles/controller";
import { useRealtimeSubtitlesPreferences, type RealtimePreferences } from "@/store/tools/realtime-subtitles/useRealtimeSubtitlesPreferences";
import { MediaSlider } from "../../Media/_shared/controls";
import { formatAccelerator } from "../../Media/AudioRecorder/accelerator";
import { ToolConfigDisclosure } from "../../_shared/ui/ToolConfigDisclosure";
import { ToolConfigPanel } from "../../_shared/ui/ToolConfigPanel";
import { ToolField } from "../../_shared/ui/ToolField";
import { ToolRadioButtonGroup } from "../../_shared/ui/ToolRadioButtonGroup";
import { ToolSwitchRow } from "../../_shared/ui/ToolSwitchRow";
import { CaptionKeys } from "./CaptionKeys";
import { AudioSelection } from "./AudioSelection";
import { ConnectionDialog } from "./ConnectionDialog";
import { LibraryTerms } from "./LibraryTerms";
import { DISPLAY_LABELS, isMac, LANGUAGE_LABELS, MODEL_HINTS, overlayTexts, REGION_LABELS, SCENE_LABELS, SILENCE_LABELS } from "./labels";
import { useSession } from "./useSession";

/** The settings of the next session. What it shows and how the subtitle window looks can change while one runs. */
export function RealtimeSettings({ status, controller }: { status: RealtimeStatus | null; controller: RealtimeController }) {
  const { t } = useTranslation("realtime");
  const preferences = useRealtimeSubtitlesPreferences();
  const { set, display, engine } = preferences;
  const { setDisplay, failed, taskModel } = useSession(controller, status);
  const [connecting, setConnecting] = useState(false);
  const locked = !!status && status.phase !== "idle";
  const paused = status?.phase === "paused";
  const connection = status?.connections.find(item => item.region === preferences.region);
  const configured = connection?.key === "saved" || connection?.key === "session";
  const glossary = useMemo(() => parseGlossary(preferences.glossary), [preferences.glossary]);
  const conflicts = glossary.issues.filter(issue => issue.code === "conflict"), long = glossary.issues.filter(issue => issue.code === "too_long");
  const names = (issues: typeof glossary.issues) => issues.slice(0, 3).map(issue => issue.text).join("、") + (issues.length > 3 ? "…" : "");
  const overlay = status?.overlay, preview = status?.preview ?? false, open = locked || preview;
  const style = (change: Partial<OverlayStyle>) => { controller.call("setOverlay", change).catch(failed); };

  return <div data-testid="realtime-settings" data-locked={locked || undefined}>
    <ToolConfigPanel icon={Settings2} title={t("settings.title")} action={<CaptionKeys status={status} controller={controller} />}>
      <ToolField label={t("settings.service")} hint={t("settings.service_hint")}>
        <Button type="button" variant="outline" className="h-8 w-full justify-start gap-2 px-2.5 text-xs font-normal" data-testid="realtime-connect" data-key={connection?.key} disabled={!status} onClick={() => setConnecting(true)}>
          <KeyRound aria-hidden className="size-3.5 text-muted-foreground" /><span className="truncate">{t("settings.service_name")} · {t(REGION_LABELS[preferences.region])}</span>
          <span className={configured ? "ml-auto text-muted-foreground" : "ml-auto text-amber-700 dark:text-amber-400"}>{t(configured ? "settings.configured" : "settings.not_configured")}</span>
        </Button>
      </ToolField>
      <AudioSelection controller={controller} locked={locked} status={status} />
      <ToolField label={t("settings.language")} htmlFor="realtime-language">
        <Select value={preferences.language} disabled={locked} onValueChange={value => set({ language: value as SpeechLanguage })}>
          <SelectTrigger id="realtime-language" data-testid="realtime-language" className="h-8 w-full text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>{SPEECH_LANGUAGES.map(value => <SelectItem key={value} value={value}>{t(LANGUAGE_LABELS[value])}</SelectItem>)}</SelectContent>
        </Select>
      </ToolField>
      <ToolField label={t("settings.display")} hint={t("settings.display_hint")}>
        <ToolRadioButtonGroup value={status && locked ? status.display : display} ariaLabel={t("settings.display")} disabled={status?.phase === "stopping"} onValueChange={setDisplay}
          options={DISPLAY_MODES.map(value => ({ value, label: t(DISPLAY_LABELS[value]), testId: "realtime-display-" + value }))} />
      </ToolField>
      <DialogTransition transitionKey={display === "source" ? "" : "translation"} className="-mx-1" stageClassName="space-y-4 px-1 pb-0.5">{display === "source" ? null : <>
        <ToolField label={t("settings.target")} htmlFor="realtime-target">
          <Select value={preferences.target} disabled={locked} onValueChange={value => set({ target: value as TargetLanguage })}>
            <SelectTrigger id="realtime-target" data-testid="realtime-target" className="h-8 w-full text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>{TARGET_LANGUAGES.map(value => <SelectItem key={value} value={value}>{t(LANGUAGE_LABELS[value])}</SelectItem>)}</SelectContent>
          </Select>
        </ToolField>
        <ToolField label={t("settings.engine")} hint={t("settings.engine_hint")} htmlFor="realtime-engine">
          <Select value={engine} disabled={locked} onValueChange={value => set({ engine: value as TranslationEngine })}>
            <SelectTrigger id="realtime-engine" data-testid="realtime-engine" className="h-8 w-full text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              {MT_MODELS.map(value => <SelectItem key={value} value={value}>{value} · {t(MODEL_HINTS[value])}</SelectItem>)}
              <SelectItem value="task-model" disabled={!taskModel}>{taskModel ? t("engine.task_model", { name: taskModel.name || taskModel.modelKey }) : t("engine.task_model_missing")}</SelectItem>
            </SelectContent>
          </Select>
        </ToolField>
        <ToolField label={t("settings.strategy")}>
          <ToolRadioButtonGroup value={preferences.pretranslate ? "live" : "final"} ariaLabel={t("settings.strategy")} disabled={locked}
            onValueChange={value => set({ pretranslate: value === "live" })} options={[
              { value: "final", label: t("settings.whole"), testId: "realtime-whole" },
              { value: "live", label: t("settings.live"), testId: "realtime-pretranslate" },
            ]} />
          {preferences.pretranslate && <p className="text-[11px] leading-relaxed text-muted-foreground">{t("settings.live_hint")}</p>}
        </ToolField>
      </>}</DialogTransition>

      {locked && <p className="text-[11px] leading-relaxed text-muted-foreground">{t("settings.locked")}</p>}

      <div className="-mb-3">
      <ToolConfigDisclosure icon={Subtitles} title={t("window.title")} testId="realtime-window" defaultOpen className="border-b-0">
        <div className="space-y-4">
          <div className="space-y-1.5">
            <div className="flex gap-2">
              <Button type="button" variant="outline" size="sm" className="h-8 min-w-0 flex-1 text-xs" data-testid="realtime-adjust" disabled={!overlay} onClick={() => { controller.call("adjustOverlay", { display: status && locked ? status.display : display, texts: overlayTexts(t) }).catch(failed); }}>
                <Palette className="size-3.5" /><span className="truncate">{t(open ? "window.adjust" : "window.preview")}</span></Button>
              {preview && <Button type="button" variant="ghost" size="sm" className="h-8 text-xs" data-testid="realtime-close-preview" onClick={() => { controller.call("closePreview", {}).catch(failed); }}>{t("window.close_preview")}</Button>}
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">{t("window.preview_hint")}</p>
          </div>
          <ToolField label={t("speakers.mark")}>
            <ToolRadioButtonGroup value={overlay?.speakerMark ?? "name"} disabled={!overlay} ariaLabel={t("speakers.mark")}
              onValueChange={speakerMark => style({ speakerMark })} options={SPEAKER_MARKS.map(value => ({
                value, label: t(({ name: "speakers.name", color: "speakers.color", off: "speakers.off" } as const)[value]), testId: "realtime-mark-" + value,
              }))} />
          </ToolField>
          <ToolSwitchRow id="realtime-visible" testId="realtime-visible" label={t("window.visible")} hint={t("window.visible_hint")} checked={overlay?.visible ?? true} disabled={!locked} onCheckedChange={visible => style({ visible })} />
          <ToolSwitchRow id="realtime-locked" testId="realtime-locked" label={t("window.locked")} hint={status?.lockShortcut ? t("window.locked_hint_keys", { keys: formatAccelerator(status.lockShortcut, isMac()) }) : t("window.locked_hint")}
            checked={overlay?.locked ?? false} disabled={!open} onCheckedChange={value => style({ locked: value })} />
          <div className="space-y-1.5" style={{ "--tool-media": "var(--tool-text)" } as CSSProperties}>
          <Slider label={t("window.font")} testId="realtime-font" value={overlay?.fontSize ?? OVERLAY_FONT.initial} min={OVERLAY_FONT.min} max={OVERLAY_FONT.max} step={OVERLAY_FONT.step} unit="px" disabled={!overlay} commit={fontSize => style({ fontSize })} />
          <Slider label={t("window.opacity")} testId="realtime-opacity" value={overlay?.opacity ?? 65} min={0} max={100} step={5} unit="%" disabled={!overlay} commit={opacity => style({ opacity })} />
          </div>
          <Button type="button" variant="ghost" size="sm" className="-ml-2 h-7 text-xs text-muted-foreground" data-testid="realtime-window-reset" disabled={!overlay} onClick={() => { controller.call("resetOverlay", {}).catch(failed); }}>
            <RotateCcw className="size-3" />{t("window.reset")}</Button>
        </div>
      </ToolConfigDisclosure>
      <ToolConfigDisclosure icon={SlidersHorizontal} title={t("advanced.title")} testId="realtime-advanced" className="border-b-0" summary={glossary.terms.length ? t("advanced.summary", { count: glossary.terms.length }) : undefined}>
        <div className="space-y-4">
          <ToolSwitchRow id="realtime-auto-save" label={t("records.autosave")} hint={t(status?.canSaveKey ? "records.auto_hint" : "records.no_storage")}
            checked={!!preferences.autoSave} disabled={locked || (!status?.canSaveKey && !preferences.autoSave)} onCheckedChange={autoSave => set({ autoSave })} />
          <ToolSwitchRow id="realtime-diarization" label={t("speakers.title")} hint={t("speakers.hint")}
            checked={preferences.diarization} disabled={locked} onCheckedChange={diarization => set({ diarization })} />
          <ToolSwitchRow id="realtime-smart-split" label={t("speakers.smart")} hint={t("speakers.smart_hint")}
            checked={preferences.smartSplit} disabled={locked} onCheckedChange={smartSplit => set({ smartSplit })} />
          <ToolField label={t("advanced.glossary")} hint={t("advanced.glossary_hint")} htmlFor="realtime-glossary" action={<LibraryTerms disabled={locked} />}>
            <Textarea id="realtime-glossary" data-testid="realtime-glossary" value={preferences.glossary} disabled={locked} maxLength={GLOSSARY_MAX_CHARACTERS} spellCheck={false} aria-invalid={conflicts.length > 0 || undefined}
              className="max-h-48 min-h-20 text-xs leading-5 md:text-xs" placeholder={t("advanced.glossary_placeholder")} onChange={event => set({ glossary: event.target.value })} />
            {conflicts.length > 0 && <p role="alert" className="text-[11px] leading-relaxed text-destructive">{t("advanced.glossary_conflict", { words: names(conflicts) })}</p>}
            {long.length > 0 && <p className="text-[11px] leading-relaxed text-amber-700 dark:text-amber-400">{t("advanced.glossary_long", { words: names(long) })}</p>}
          </ToolField>
          <ToolField label={t("advanced.scene")} hint={t("advanced.scene_hint")}>
            <ToolRadioButtonGroup value={preferences.scene} ariaLabel={t("advanced.scene")} disabled={locked} onValueChange={scene => set({ scene })} options={SCENES.map(value => ({ value, label: t(SCENE_LABELS[value]), testId: "realtime-scene-" + value }))} />
          </ToolField>
          <ToolField label={t("advanced.silence")} hint={t("advanced.silence_hint")}>
            <ToolRadioButtonGroup value={String(preferences.sentenceSilence)} ariaLabel={t("advanced.silence")} disabled={locked} onValueChange={value => set({ sentenceSilence: Number(value) as SentenceSilence })}
              options={SENTENCE_SILENCES.map(value => ({ value: String(value), label: t(SILENCE_LABELS[value]), testId: "realtime-silence-" + value }))} />
          </ToolField>
          <div className="grid grid-cols-2 gap-3">
            <Limit field="minutes" label={t("advanced.minutes")} hint={t("advanced.minutes_hint")} disabled={locked && !paused} whole />
            <Limit field="budget" label={t("advanced.budget")} hint={t("advanced.budget_hint")} disabled={locked && !paused} />
          </div>
          {engine === "task-model" && <Limit field="tokens" label={t("advanced.tokens")} hint={t("advanced.tokens_hint")} disabled={locked && !paused} whole />}
        </div>
      </ToolConfigDisclosure>
      </div>
    </ToolConfigPanel>
    {status && <ConnectionDialog open={connecting} onOpenChange={setConnecting} status={status} controller={controller} />}
  </div>;
}

/** Follows the pointer here at once, and tells the main process a few times a second. */
function Slider({ label, value, unit, commit, testId, ...props }: { label: string; value: number; unit: string; min: number; max: number; step: number; disabled: boolean; testId: string; commit: (value: number) => void }) {
  const [draft, setDraft] = useState<number | null>(null);
  useEffect(() => {
    if (draft === null) return;
    const timer = setTimeout(() => commit(draft), 80);
    return () => clearTimeout(timer);
  }, [draft]); // eslint-disable-line react-hooks/exhaustive-deps
  // The window has it now.
  useEffect(() => { setDraft(current => current === value ? null : current); }, [value]);
  const shown = draft ?? value;
  return <ToolField label={label} htmlFor={testId} action={<span className="text-[11px] tabular-nums text-muted-foreground">{shown}{unit}</span>}>
    <MediaSlider {...props} id={testId} data-testid={testId} value={shown} className="w-full" onChange={event => setDraft(Number(event.target.value))} />
  </ToolField>;
}

/** A number is taken when it is one the session accepts; anything else stays in the field and goes when it is left. */
function Limit({ field, label, hint, disabled, whole = false }: { field: "minutes" | "budget" | "tokens" & keyof RealtimePreferences; label: string; hint: string; disabled: boolean; whole?: boolean }) {
  const value = useRealtimeSubtitlesPreferences(state => state[field]), set = useRealtimeSubtitlesPreferences(state => state.set);
  const { min, max } = LIMITS[field];
  const [draft, setDraft] = useState<string | null>(null);
  const valid = (text: string) => { const number = Number(text); return text.trim() !== "" && Number.isFinite(number) && number >= min && number <= max && (!whole || Number.isInteger(number)); };
  return <ToolField label={label} hint={hint} htmlFor={"realtime-" + field}>
    <Input id={"realtime-" + field} data-testid={"realtime-" + field} type="number" inputMode="decimal" min={min} max={max} step={whole ? 1 : 0.5} disabled={disabled} className="h-8 text-xs tabular-nums md:text-xs" value={draft ?? String(value)}
      aria-invalid={draft !== null && !valid(draft) || undefined} onBlur={() => setDraft(null)} onChange={event => { const text = event.target.value; setDraft(text); if (valid(text)) set({ [field]: Number(text) }); }} />
  </ToolField>;
}
