import type { z } from "zod";
import { toAgentSettings } from "@/media-converter/agent-contract";
import { mediaConfirmation, mediaValues } from "@/services/media-converter/agent-labels";
import { MediaAgentError, assertMediaSupported, cancelMediaTask, findMediaTask, inspectMedia, listMediaTasks, mediaError, outputOf, planMedia, startMediaPlan, startedResult } from "@/services/media-converter/agent-media";
import type { EXTERNAL_TOOLS } from "../catalog";
import { confirmed, pathItem } from "../confirmations";
import { checkActive, ExternalToolError, type ExternalToolContext } from "../errors";

type Input<K extends "inspect_media_files" | "start_media_conversion" | "get_media_tasks" | "cancel_media_task"> = z.output<(typeof EXTERNAL_TOOLS)[K]["inputSchema"]>;
const SUMMARIES = { compress: "media_compress", convert: "media_convert", "extract-audio": "media_extract" } as const;

/** Converter failures as external tool errors: the same codes, with what to do next. */
async function media<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) { throw error instanceof MediaAgentError ? new ExternalToolError(error.code, error.detail) : error; }
}

export const inspectMediaFiles = (input: Input<"inspect_media_files">) => media(() => inspectMedia(input));
export const getMediaTasks = (input: Input<"get_media_tasks">) => media(() => listMediaTasks(input));

export const startMediaConversion = (input: Input<"start_media_conversion">, ctx: ExternalToolContext) => media(async () => {
  assertMediaSupported();
  // Checked and planned in the main process first: the dialog shows what will run, and what runs is this plan.
  const plan = await planMedia(input, toAgentSettings(input), outputOf(input));
  checkActive(ctx);
  const overwrite = input.conflict === "overwrite";
  return confirmed(ctx, "start_media_conversion", {
    action: "media", summary: SUMMARIES[plan.settings.task], values: mediaValues(plan.settings, plan.directory, plan.files.length),
    items: plan.files.map(file => pathItem(file.path)), media: mediaConfirmation(plan),
  }, () => media(async () => {
    checkActive(ctx);
    const started = await startMediaPlan(plan.planId);
    if (!started.tasks.length) throw mediaError("nothing_to_convert", { rejected: started.rejected });
    return { ...startedResult(plan, started), next: "Nothing is finished yet. Poll get_media_tasks with these taskIds until each has ended; a succeeded task lists its output paths." };
  }), { destructive: overwrite });
});

export const cancelMediaConversion = (input: Input<"cancel_media_task">, ctx: ExternalToolContext) => media(async () => {
  const task = await findMediaTask(input.taskId);
  checkActive(ctx);
  // Refused before anyone is asked: the user's own task, or one that has ended.
  if (task.startedBy !== "agent") throw mediaError("not_started_by_agent");
  if (task.finishedAt !== null || !["analyzing", "queued", "running"].includes(task.state.status)) throw mediaError("not_running", { status: task.state.status });
  return confirmed(ctx, "cancel_media_task", {
    action: "media", summary: "cancel_media", values: { name: task.fileName.slice(0, 200) }, items: task.path ? [pathItem(task.path)] : [],
  }, () => media(async () => {
    // The queue can change while a confirmation is pending. Recheck just the item that was shown.
    const current = await findMediaTask(input.taskId);
    checkActive(ctx);
    if (current.startedBy !== "agent") throw mediaError("not_started_by_agent");
    if (current.addedAt !== task.addedAt || current.path !== task.path || current.finishedAt !== null ||
      !["analyzing", "queued", "running"].includes(current.state.status)) throw mediaError("not_running", { status: current.state.status });
    await cancelMediaTask(input.taskId);
    return { taskId: input.taskId, status: "cancelling", next: "get_media_tasks shows cancelled once the unfinished output is removed." };
  }));
});
