import type { z } from "zod";
import { getStudioTranscriptionController, type TranscriptionBatchSettings } from "@/services/subtitle-studio/transcription-controller";
import { fitTranscriptionConfig } from "@/subtitle-studio/transcription-model-profiles";
import { agentTranscriptionMismatch, planAgentTranscription } from "@/services/subtitle-studio/transcription-batch-mode";
import { useStudioPreferences } from "@/store/tools/subtitle-studio/preferences";
import type { EXTERNAL_TOOLS } from "../catalog";
import { confirmed, pathItem } from "../confirmations";
import { checkActive, ExternalToolError, type ExternalToolContext } from "../errors";
import { bounded, studioApi } from "./studio";

type TranscriptionInput = z.output<typeof EXTERNAL_TOOLS.start_studio_transcription.inputSchema>;
const MODEL_MISMATCH_HINTS = {
  recognize_only: "This model only recognizes existing Studio cues again. Transcribe with a whole-media model (such as large-v3-q5_0) first.",
  language: "This model recognizes only its own language: pass that language, or choose another model.",
} as const;

export async function startStudioTranscription(input: TranscriptionInput, ctx: ExternalToolContext) {
  studioApi();
  const controller = getStudioTranscriptionController();
  await controller.refresh(); checkActive(ctx);
  const before = controller.getState();
  // The user's own drafts on the Studio page are theirs: never touch them.
  if (before.drafts.length || before.selecting || before.submitting) throw new ExternalToolError("transcription_drafts_pending", { hint: "The user has unsubmitted transcription drafts in Subtitle Studio." });
  // This batch's mode is the caller's choice; leaving it out follows Settings → Assistant, never the page's mode.
  const plan = planAgentTranscription(before, input, useStudioPreferences.getState().agentTranscriptionMode);
  // The assistant-facing codes drop the Studio page's prefix: this mode is the caller's own choice.
  if (!plan.ok) throw new ExternalToolError(plan.error.replace(/^studio_/u, ""), plan.hint ? { hint: plan.hint } : undefined);
  // A model that only recognizes cues again, or a language the model cannot be told, is refused with the reason
  // (it would otherwise read as "not ready"); settings from the Studio page fall back as they do there.
  const mismatch = agentTranscriptionMismatch(plan, input);
  if (mismatch === "recognize_only" || (mismatch === "language" && input.language)) {
    throw new ExternalToolError("transcription_model_unsupported", { reason: mismatch, hint: MODEL_MISMATCH_HINTS[mismatch] });
  }
  // This batch neither borrows nor changes the user's automatic translation and export switches.
  const batch: TranscriptionBatchSettings = { config: plan.mode === "standard" ? fitTranscriptionConfig(plan.config) : plan.config,
    autoTranslation: { ...before.autoTranslation, enabled: false } };
  const problem = controller.batchReadiness(batch).reason;
  if (problem && problem !== "no_media") throw new ExternalToolError("transcription_not_ready", { reason: problem,
    hint: problem === "device_unavailable" || problem === "accelerator_not_ready" ? "Choose Auto or CPU for this mode in Studio."
      : plan.mode === "japanese_asmr" && (problem === "model_not_ready" || problem === "vad_not_ready")
        ? "In Subtitle Studio choose Japanese/ASMR, then Manage resources and quick setup. Use standard for other languages."
        : "Check the runtime and the selected model in Subtitle Studio first." });

  return confirmed(ctx, "start_studio_transcription", {
    action: "transcription", summary: "transcription", values: { count: input.paths.length, mode: plan.mode, model: plan.mode === "japanese_asmr" ? "Japanese/ASMR" : plan.config.modelId, language: plan.config.language },
    items: input.paths.map(pathItem),
  }, async () => {
    checkActive(ctx);
    const current = controller.getState();
    if (current.drafts.length || current.selecting || current.submitting) throw new ExternalToolError("transcription_drafts_pending");
    const owned: string[] = [];
    try {
      const page = await controller.selectMediaFromPaths({ paths: input.paths, ...(input.recursive ? { recursive: true } : {}) });
      const selected = controller.getState();
      owned.push(...selected.drafts.map(draft => draft.id));
      checkActive(ctx);
      if (!page || page.matched === 0 || !owned.length) throw new ExternalToolError(selected.error ?? "no_media_found");
      const readiness = controller.batchReadiness(batch);
      if (!readiness.canEnqueue || readiness.readyCount !== owned.length) {
        throw new ExternalToolError(readiness.reason ? "transcription_not_ready" : "media_not_ready", {
          ...(readiness.reason ? { reason: readiness.reason } : {}),
          files: selected.drafts.slice(0, 20).map(draft => ({ name: bounded(draft.displayName), status: draft.status, ...(draft.error ? { error: draft.error } : {}) })),
        });
      }
      const admission = await controller.enqueue({ expectedDraftIds: owned, autoExport: null, mode: plan.mode, holdOnReview: false, batch });
      if (!admission) throw new ExternalToolError(controller.getState().error ?? "transcription_not_admitted");
      return {
        batchId: admission.batchId, status: "queued", mode: plan.mode, ...(page.nextOffset !== undefined ? { moreMediaNotQueued: true } : {}),
        // Saying which settings went unused stops the caller from assuming they applied.
        ...(plan.ignoredSettings?.length ? { ignoredSettings: plan.ignoredSettings,
          note: `Ran as ${plan.mode === "japanese_asmr" ? "Japanese/ASMR" : "standard"}; ${plan.ignoredSettings.join(", ")} ${plan.ignoredSettings.length > 1 ? "were" : "was"} not used because this pipeline sets ${plan.ignoredSettings.length > 1 ? "them" : "it"} itself.` } : {}),
        tasks: admission.tasks.map(task => ({ taskId: task.taskId, name: bounded(task.displayName), status: task.status })),
        next: "Follow progress with get_studio_tasks(kind=transcription); a completed task has a documentId, and a japanese_asmr task may report reviewCount ranges for list_studio_transcription_review.",
      };
    } finally {
      for (const draft of controller.getState().drafts) {
        if (owned.includes(draft.id) && !["submitting", "submission_unknown"].includes(draft.status)) controller.removeDraft(draft.id);
      }
    }
  });
}
