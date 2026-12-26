import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { getStudioTranscriptionController } from "@/services/subtitle-studio/transcription-controller";
import { showToast } from "@/utils/toast";

/** Adds files to the transcription drafts of Subtitle Studio and shows them there; the user starts the transcription. */
export function useTranscribe() {
  const { t } = useTranslation("recorder");
  const navigate = useNavigate();
  return useCallback(async (path: string) => {
    const studio = getStudioTranscriptionController();
    const [admission] = await studio.addMediaFiles([path]) ?? [];
    if (!admission) { showToast(t("toast.transcribe_busy"), "error"); return; }
    if (admission === "failed") { showToast(t("transfer.failed"), "error"); return; }
    if (admission === "pending") showToast(t("transfer.full"), "error");
    if (admission === "existing") showToast(t("transfer.existing"));
    navigate("/tools/subtitle/studio?view=transcription");
  }, [t, navigate]);
}
