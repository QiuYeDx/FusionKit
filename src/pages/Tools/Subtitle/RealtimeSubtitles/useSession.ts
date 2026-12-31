import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { DISPLAY_MODES, type DisplayMode, type RealtimeStatus, type StartRequest } from "@/realtime-subtitles/contract";
import { realtimeErrorCodeOf, type RealtimeController } from "@/services/realtime-subtitles/controller";
import { limitsOf, useRealtimeSubtitlesPreferences } from "@/store/tools/realtime-subtitles/useRealtimeSubtitlesPreferences";
import useModelStore from "@/store/useModelStore";
import { showToast } from "@/utils/toast";
import { ERROR_LABELS, overlayTexts } from "./labels";

/** The model that is set for translation tasks, as a session needs it; null when none can be used. */
export function useTaskModel(): StartRequest["taskModel"] {
  const profile = useModelStore(state => state.profiles.find(item => item.id === state.assignment.taskExecution) ?? null);
  if (!profile?.modelKey || !profile.baseUrl) return null;
  const { name, apiKey, modelKey, baseUrl: endpoint, apiFormat, outputTokenParameter, tokenPricing } = profile;
  return { name, apiKey, modelKey, endpoint, apiFormat, outputTokenParameter, price: { input: tokenPricing?.inputTokensPerMillion || 0, output: tokenPricing?.outputTokensPerMillion || 0 } };
}

/** What the page's buttons do. */
export function useSession(controller: RealtimeController, status: RealtimeStatus | null) {
  const { t } = useTranslation("realtime");
  const preferences = useRealtimeSubtitlesPreferences();
  const taskModel = useTaskModel();
  const failed = useCallback((error: unknown) => showToast(t(ERROR_LABELS[realtimeErrorCodeOf(error)]), "error"), [t]);
  const start = useCallback(async (keyboard = false) => {
    const current = keyboard ? useRealtimeSubtitlesPreferences.getState() : preferences;
    if (keyboard && (current.capture !== "system" || !current.acknowledged || !current.quickStart || current.autoSave === null)) return;
    const { region, language, display, target, engine, scene, sentenceSilence, pretranslate, glossary } = current;
    await controller.call("start", {
      microphone: keyboard || current.capture === "system" ? undefined : {
        inputId: current.inputId, dual: current.capture === "both", confirmed: true,
      },
      diarization: current.diarization, smartSplit: current.smartSplit, autoSave: useRealtimeSubtitlesPreferences.getState().autoSave === true,
      region, language, display, target, engine, scene, sentenceSilence, pretranslate, glossary, limits: limitsOf(current), taskModel: engine === "task-model" ? taskModel : null, acknowledged: true, texts: overlayTexts(t),
    });
  }, [controller, preferences, taskModel, t]);
  const setDisplay = useCallback((display: DisplayMode) => {
    if (!DISPLAY_MODES.includes(display)) return;
    preferences.set({ display });
    if (status && (status.phase !== "idle" || status.preview)) controller.call("setDisplay", { display }).catch(failed);
  }, [controller, failed, preferences, status]);
  return { start, setDisplay, failed, taskModel };
}
