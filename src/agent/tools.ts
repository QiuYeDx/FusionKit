import { tool } from "ai";
import { planningAgentTools } from "./planning-tools";
import { modernAgentTools } from "./modern-tools";
import { knowledgeAgentTools } from "./knowledge-tools";
import { mediaAgentTools } from "./media-tools";
import { webAgentTools } from "./web-tools";
import { navigationAgentTools } from "./navigation-tools";
import {
  scanSubtitleFilesSchema,
  queueTranslateSchema,
  queueConvertSchema,
  queueExtractSchema,
  inspectRenamePathsSchema,
  createNameTranslationPlanSchema,
  applyNameTranslationPlanSchema,
  scanSubtitleRecoveryTasksSchema,
  queueRecoveredSubtitleTranslateSchema,
} from "./tool-schemas";
import {
  executeScan,
  executeQueueTranslate,
  executeQueueConvert,
  executeQueueExtract,
  executeInspectRenamePaths,
  executeCreateNameTranslationPlan,
  executeApplyNameTranslationPlan,
  executeScanSubtitleRecoveryTasks,
  executeQueueRecoveredSubtitleTranslate,
} from "./tool-executor";

// ---------------------------------------------------------------------------
// AI SDK Tool Definitions — 字幕工具 + 名称翻译工具
// ---------------------------------------------------------------------------

export const agentTools = {
  ...planningAgentTools,
  ...modernAgentTools,
  ...knowledgeAgentTools,
  ...mediaAgentTools,
  ...webAgentTools,
  ...navigationAgentTools,
  scan_subtitle_files: tool({
    description:
      "Scan one or more directories for subtitle conversion or language extraction inputs (LRC/SRT/VTT/ASS/SSA/SBV). " +
      "Returns a list of discovered file paths with metadata. " +
      "Only folders the user typed (or folders inside them) are accepted; without one, ask the user for the path. " +
      "Do not use this scan result to authorize subtitle translation; queue_subtitle_translate opens a fixed native picker.",
    inputSchema: scanSubtitleFilesSchema,
    execute: async (args, options) => executeScan(args, options.abortSignal),
  }),

  queue_subtitle_translate: tool({
    description:
      "Add subtitle files to the TRANSLATION queue. " +
      "Translates subtitle text from one language to another; settings the user did not ask for follow the subtitle translator page. " +
      "Supports languages: ZH(Chinese), JA(Japanese), EN(English), KO(Korean), FR(French), DE(German), ES(Spanish), RU(Russian), PT(Portuguese). " +
      "When the user requests an explicit slice length such as 按照1200分词 / every 1200 tokens, set sliceType=CUSTOM and customSliceLength to that number. " +
      "When the user typed subtitle file or folder paths, pass them in paths (and a typed output folder in outputDirectory); otherwise FusionKit's native file picker opens and only the selected files are queued. " +
      "Only paths the user typed are accepted. Never pass filePaths, scan ids or outputDir.",
    inputSchema: queueTranslateSchema,
    execute: async (args, options) => executeQueueTranslate(args, options.abortSignal),
  }),

  queue_subtitle_convert: tool({
    description:
      "Add subtitle files to the FORMAT CONVERSION queue. " +
      "Converts between any two subtitle formats among LRC, SRT, VTT, ASS, SSA and SBV. " +
      "Use filePaths for small explicit lists, or use scanId + batchStart + batchSize from a previous scan result for large batch queueing. " +
      "filePaths accepts only paths the user typed (or files inside them) and files a scan returned.",
    inputSchema: queueConvertSchema,
    execute: async (args, options) => executeQueueConvert(args, options.abortSignal),
  }),

  queue_subtitle_extract: tool({
    description:
      "Add subtitle files to the LANGUAGE EXTRACTION queue. " +
      "Extracts one language (Chinese or Japanese) from bilingual LRC/SRT/VTT/ASS/SSA/SBV subtitles, keeping the input format. " +
      "Use filePaths for small explicit lists, or use scanId + batchStart + batchSize from a previous scan result for large batch queueing. " +
      "filePaths accepts only paths the user typed (or files inside them) and files a scan returned.",
    inputSchema: queueExtractSchema,
    execute: async (args, options) => executeQueueExtract(args, options.abortSignal),
  }),

  inspect_rename_paths: tool({
    description:
      "Inspect file or directory paths before file/folder name translation or batch rename. " +
      "Use this when the user's rename scope is ambiguous or you need to know whether a path is a file or directory. " +
      "Only paths the user typed (or what is inside them) are accepted, and the folder of a typed file when the user asked for its folder. " +
      "This tool never changes the filesystem.",
    inputSchema: inspectRenamePathsSchema,
    execute: async (args, options) => executeInspectRenamePaths(args, options.abortSignal),
  }),

  create_name_translation_plan: tool({
    description:
      "Create a dry-run plan for translating file or folder names without changing file contents or the filesystem. " +
      "Use this for 文件名/文件夹名/重命名/改名/name translation requests. " +
      "Only paths the user typed (or what is inside them) are accepted as roots, and the folder of a typed file when the user asked for its folder; otherwise ask the user for the path. " +
      "Always call this before any rename apply. It returns a planId, the proposed names, counts and warnings; items with problems are skipped, not blocking.",
    inputSchema: createNameTranslationPlanSchema,
    execute: async (args, options) => executeCreateNameTranslationPlan(args, options.abortSignal),
  }),

  apply_name_translation_plan: tool({
    description:
      "Apply a previously created name translation plan after explicit user confirmation. " +
      "Never call this automatically from Auto Execute mode. The latest user message must clearly confirm applying the rename plan.",
    inputSchema: applyNameTranslationPlanSchema,
    execute: async (args, options) => executeApplyNameTranslationPlan(args, options.abortSignal),
  }),

  scan_subtitle_recovery_tasks: tool({
    description:
      "Scan for FusionKit recovery manifests (*.fusionkit.resume.json) to find unfinished subtitle translation tasks. " +
      "Use this when the user wants to resume/recover/continue previous failed or interrupted subtitle translations. " +
      "Pass a folder or manifest path the user typed in path; otherwise a picker opens. " +
      "Returns a recoveryScanId and candidate preview. Do NOT use scan_subtitle_files for recovery manifests.",
    inputSchema: scanSubtitleRecoveryTasksSchema,
    execute: async (args, options) => executeScanSubtitleRecoveryTasks(args, options.abortSignal),
  }),

  queue_recovered_subtitle_translate: tool({
    description:
      "Add recovered subtitle translation candidates to the translation queue. " +
      "Use only the recoveryScanId from scan_subtitle_recovery_tasks; a fixed native picker reauthorizes the output directory once per scan, and later batches of that scan reuse it. " +
      "Language and slice strategy are determined by the recovery manifest.",
    inputSchema: queueRecoveredSubtitleTranslateSchema,
    execute: async (args, options) => executeQueueRecoveredSubtitleTranslate(args, options.abortSignal),
  }),
};
