import { tool } from "ai";
import useAgentStore from "@/store/agent/useAgentStore";
import { useMediaConverterPreferences } from "@/store/tools/media/useMediaConverterPreferences";
import { PRODUCT_MEDIA_DEFAULTS, mediaConversionSchema, mediaInspectSchema, mediaTasksSchema, toAgentSettings, type MediaConversionDefaults, type MediaConversionInput } from "@/media-converter/agent-contract";
import type { AgentOutput, AgentSettings, ConversionSettings } from "@/media-converter/contract";
import { MediaAgentError, assertMediaSupported, inspectMedia, listMediaTasks, outputOf, planMedia, startMediaPlan, startedResult } from "@/services/media-converter/agent-media";
import { countLosses, mediaValues } from "@/services/media-converter/agent-labels";
import { exposePrepared, failed, receipt, run, sessionMessages, succeeded, type Context } from "./modern-tools";
import { registerPreparedAction, type PreparedActionResult } from "./prepared-actions";
import { SettingsResolver } from "./tool-page-settings";
import { latestUserMessageText, userMentionedPath, userRequestedOverwrite } from "./user-intent-authority";

// ---------------------------------------------------------------------------
// The media converter for the assistant (R-AGENT-01). Only paths the user typed
// are read; a conversion is checked and planned first, and the card runs exactly
// that plan. The converter itself is shared with external agents.
// ---------------------------------------------------------------------------

const SUMMARY_KEYS = { compress: "home:prepared_media_compress_summary", convert: "home:prepared_media_convert_summary", "extract-audio": "home:prepared_media_extract_summary" } as const;
const TITLES = { compress: "Compress video", convert: "Convert media", "extract-audio": "Extract audio" } as const;
const fileName = (path: string) => path.split(/[\\/]/).pop() || path;
/** The converter's codes as this assistant's: a card that outlived its plan is `media_plan_expired`. */
const codeOf = (code: string) => code === "plan_expired" ? "media_plan_expired" : code;

async function media(work: () => Promise<PreparedActionResult>): Promise<PreparedActionResult> {
  try { return await work(); }
  catch (error) { if (error instanceof MediaAgentError) return failed(codeOf(error.code), error.detail); throw error; }
}

/** Every path must be one the user typed in this session, or inside a folder they typed. */
function typed(ctx: Context, paths: readonly (string | undefined)[]): boolean {
  const messages = sessionMessages(ctx.sessionId);
  return paths.every(path => path === undefined || userMentionedPath(messages, path));
}

/** The page's settings stand in for what the user did not say; its "overwrite" never does. */
function pageDefaults(): { defaults: MediaConversionDefaults; output: AgentOutput } {
  try {
    const { compress, convert, extract, output } = useMediaConverterPreferences.getState();
    return {
      defaults: { compress: { ...compress, codec: compress.codec ?? "auto" }, convert: { preferRemux: convert.preferRemux, tier: convert.tier }, extract: { ...extract } },
      output: output.mode === "directory" ? { mode: "known", directoryId: output.directory.id } : { mode: "source" },
    };
  } catch { return { defaults: PRODUCT_MEDIA_DEFAULTS, output: { mode: "source" } }; }
}

function appliedSettings(input: MediaConversionInput, requested: AgentSettings, settings: ConversionSettings, directory: string | null) {
  const resolver = new SettingsResolver();
  const note = (name: string, value: unknown, asked: unknown) => resolver.note(name, value, asked === undefined ? "tool_page" : "user");
  note("quality", settings.tier, input.quality);
  if (settings.task === "compress") {
    resolver.note("codec", settings.codec, input.codec !== undefined && input.codec !== "auto" ? "user" : requested.task === "compress" && requested.codec === "auto" ? "default" : "tool_page");
    note("container", settings.container, input.container);
    note("maxShortSide", settings.maxShortSide ?? "original", input.maxShortSide);
  } else if (settings.task === "extract-audio") {
    note("format", settings.format, input.format);
    note("allTracks", settings.allTracks, input.allTracks);
  }
  note("output", directory ?? "next to each file", input.outputDirectory);
  resolver.note("conflict", input.conflict, input.conflict === "overwrite" ? "user" : "default");
  return resolver.applied;
}

async function prepare(input: MediaConversionInput, ctx: Context): Promise<PreparedActionResult> {
  assertMediaSupported();
  if (!typed(ctx, [...input.paths, input.outputDirectory])) return failed("media_path_not_typed");
  const overwrite = input.conflict === "overwrite";
  if (overwrite && !userRequestedOverwrite(latestUserMessageText(sessionMessages(ctx.sessionId)))) return failed("media_overwrite_not_requested");
  const page = pageDefaults();
  const requested = toAgentSettings(input, page.defaults);
  const plan = await planMedia(input, requested, input.outputDirectory ? outputOf(input) : page.output);
  ctx.check();

  const refused = [...plan.skipped.map(item => ({ path: item.path, error: item.reason as string })), ...plan.rejected.map(item => ({ path: item.path, error: item.code as string }))];
  const rows = (files: readonly { path: string; error?: string }[], status: "ready" | "queued") =>
    files.map((file, index) => ({ id: `media-${index + 1}`, name: fileName(file.path), status: file.error ? "failed" as const : status, ...(file.error ? { error: file.error } : {}) }));
  const losses = countLosses(plan);
  const replaces = plan.files.flatMap(file => file.replaces);
  const sessionId = ctx.sessionId;
  const { task } = plan.settings;
  const action = registerPreparedAction({
    sessionId, toolKey: "mediaConverter", title: TITLES[task],
    summary: `${plan.files.length} files: ${plan.files.slice(0, 5).map(file => fileName(file.path)).join(", ")}`,
    summaryKey: SUMMARY_KEYS[task], summaryValues: mediaValues(plan.settings, plan.directory, plan.files.length),
    preparationReceipt: receipt("preparation", rows([...plan.files, ...refused], "ready")),
    media: { losses, replaces },
    // Replacing files and losing content are the user's to accept, in every execution mode (AC-AGENT-01-4).
    ...(losses.length || replaces.length ? { requiresConfirmation: true } : {}),
    execute: () => media(async () => {
      if (!useAgentStore.getState().hasSession(sessionId)) return failed("agent_session_changed");
      const started = await startMediaPlan(plan.planId);
      const ids = new Map(started.tasks.map(item => [item.path, item.taskId]));
      const items = plan.files.map((file, index) => {
        const taskId = ids.get(file.path);
        return { id: taskId ?? `media-${index + 1}`, name: fileName(file.path), status: taskId ? "queued" as const : "failed" as const,
          ...(taskId ? { taskId } : { error: started.rejected.find(item => item.path === file.path)?.code ?? "prepared_action_failed" }) };
      });
      const data = { receipt: receipt("submission", items), ...startedResult(plan, started) };
      return started.tasks.length ? succeeded({ ...data, executionStatus: "queued" }) : failed("nothing_to_convert", data);
    }),
  });
  return exposePrepared(action, ctx, {
    appliedSettings: appliedSettings(input, requested, plan.settings, plan.directory),
    ...(losses.length ? { losses: plan.files.filter(file => file.losses.length).slice(0, 50).map(file => ({ name: fileName(file.path), losses: file.losses })) } : {}),
    ...(replaces.length ? { replaces: replaces.slice(0, 50) } : {}),
    ...(refused.length ? { notConverted: refused.slice(0, 50).map(item => ({ name: fileName(item.path), reason: item.error })) } : {}),
  });
}

export const mediaAgentTools = {
  inspect_media_files: tool({
    description: "Describe audio and video files the user typed the paths of: container, duration, size, bit rate, video codec, resolution, frame rate, HDR, audio tracks, subtitles and chapters. "
      + "Folders give their media files (at most 50 described; subfolders only with recursive=true, when asked). Use it when the user asks about a file or the choice of conversion depends on it; prepare_media_conversion checks the files itself. Read only.",
    inputSchema: mediaInspectSchema,
    execute: (args, options) => run(mediaInspectSchema, args, options, (input, ctx) => media(async () => {
      assertMediaSupported();
      if (!typed(ctx, input.paths)) return failed("media_path_not_typed");
      const result = await inspectMedia(input);
      ctx.check();
      return succeeded(result);
    })),
  }),
  prepare_media_conversion: tool({
    description: "Prepare compressing videos, converting audio/video formats or extracting audio on this computer (no model, no upload). Pass the paths the user typed, exactly as typed; paths they did not type are refused, outputDirectory included, and there is no file picker. "
      + "task compress takes quality, codec, container and maxShortSide; convert needs format; extract_audio takes format (copy keeps the original track) and allTracks. Pass only what the user asked for: the rest follows the media converter page and comes back in appliedSettings. "
      + "FusionKit chooses the encoder; ffmpeg options do not exist here. At most 100 files. conflict overwrite only when the user's latest message asks to replace files. Originals are never changed. "
      + "Creates a card the user confirms; auto mode submits, except when files are replaced or something is lost (see losses), which the user always confirms. Planning is not completion: use get_media_tasks.",
    inputSchema: mediaConversionSchema,
    execute: (args, options) => run(mediaConversionSchema, args, options, (input, ctx) => media(() => prepare(input, ctx))),
  }),
  get_media_tasks: tool({
    description: "Read media conversion tasks and their progress: status, percent, speed, remaining seconds, sizes, warnings, and the output paths once succeeded. Pass taskIds from a submitted conversion, or leave them out to list all, the latest first. "
      + "skipped not_smaller means compressing did not make the file smaller, so only the original was kept. Queued or running is not finished. Read only.",
    inputSchema: mediaTasksSchema,
    execute: (args, options) => run(mediaTasksSchema, args, options, (input, ctx) => media(async () => {
      const result = await listMediaTasks(input);
      ctx.check();
      return succeeded(result);
    })),
  }),
};
