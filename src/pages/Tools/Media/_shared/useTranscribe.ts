import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { getStudioTranscriptionController } from "@/services/subtitle-studio/transcription-controller";
import { showToast } from "@/utils/toast";

/** Adds files to the transcription drafts of Subtitle Studio and shows them there; the user starts the transcription. */
export function useTranscribe() {
  const { t } = useTranslation("recorder");
  const navigate = useNavigate();
  return useCallback(async (paths: string[]) => {
    const added = await getStudioTranscriptionController().selectMediaFromPaths({ paths });
    if (!added?.matched) { showToast(t("toast.transcribe_busy"), "error"); return; }
    navigate("/tools/subtitle/studio?view=transcription");
  }, [t, navigate]);
}
