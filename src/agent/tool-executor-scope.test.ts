import { beforeEach, describe, expect, it, vi } from "vitest";
import useAgentStore, { executeTasksInStores } from "@/store/agent/useAgentStore";
import { patchActiveSlot, useTestSession } from "@/store/agent/agent-store-test-utils";
import useSubtitleConverterStore from "@/store/tools/subtitle/useSubtitleConverterStore";
import useSubtitleExtractorStore from "@/store/tools/subtitle/useSubtitleExtractorStore";
import { actionErrorMessage } from "@/pages/HomeAgent/components/action-error";
import * as agentNamePlan from "@/services/name-translation/agentPlan";
import { executeQueueConvert, executeQueueExtract, executeApplyNameTranslationPlan, executeCreateNameTranslationPlan, executeInspectRenamePaths, executeScan } from "./tool-executor";
import { TaskStatus, SubtitleConvertFormat } from "@/type/subtitle";
import { planningAgentTools } from "./planning-tools";

vi.mock("@/utils/toast", () => ({ showToast: vi.fn() }));
const invoke = vi.fn();
const args = { filePaths: ["C:/new.srt"], to: "LRC", outputMode: "source", conflictPolicy: "index", batchStart: 0, batchSize: 100 } as const;
const task = (name: string) => ({ fileName: name, fileContent: "test", from: SubtitleConvertFormat.SRT, to: SubtitleConvertFormat.LRC, originFileURL: `C:/${name}`, targetFileURL: "C:/", status: TaskStatus.NOT_STARTED, progress: 0 });
const say = (content: string) => useAgentStore.getState().addMessage({ id: `user-${Math.random()}`, role: "user", content, timestamp: Date.now() });
beforeEach(() => {
  vi.restoreAllMocks(); invoke.mockReset().mockResolvedValue("1\n00:00:00,000 --> 00:00:01,000\nhello");
  vi.stubGlobal("window", { ipcRenderer: { invoke } });
  useAgentStore.getState().resetSession();
  useAgentStore.setState({ executionMode: "queue_only" });
  useSubtitleConverterStore.setState({ notStartedTasks: [task("old.srt")], pendingTasks: [], resolvedTasks: [], failedTasks: [], outputMode: "source", outputURL: "" });
  useSubtitleExtractorStore.setState({ notStartedTasks: [], pendingTasks: [], resolvedTasks: [], failedTasks: [], outputMode: "source", outputURL: "" });
});

describe("Agent exact queue receipts", () => {
  beforeEach(() => say("处理 C:/old.srt、C:/new.srt、C:/one.srt、C:/two.srt，以及 C:/one 和 C:/two"));
  it("reports bounded queue metadata without subtitle bodies or source paths", async () => {
    const result = await planningAgentTools.get_classic_subtitle_tasks.execute!({ store: "convert", offset: 0, limit: 1 }, { toolCallId: "read", messages: [] });
    expect(result).toMatchObject({ success: true, data: { total: 1, hasMore: false, items: [{ fileName: "old.srt", status: "queued" }] } });
    expect(JSON.stringify(result)).not.toContain("fileContent");
    expect(JSON.stringify(result)).not.toContain("C:/");
  });
  it.each(["auto_execute", "ask_before_execute"] as const)("%s starts only the newly admitted task", async mode => {
    useAgentStore.setState({ executionMode: mode });
    const start = vi.spyOn(useSubtitleConverterStore.getState(), "startTask").mockImplementation(() => {});
    const all = vi.spyOn(useSubtitleConverterStore.getState(), "startAllTasks").mockImplementation(() => {});
    const result = await executeQueueConvert({ ...args, filePaths: [...args.filePaths] });
    expect(result.data.queuedCount).toBe(1);
    if (mode === "ask_before_execute") {
      useSubtitleConverterStore.getState().addTask(task("later.srt"));
      expect(start).not.toHaveBeenCalled();
      useAgentStore.getState().confirmExecution();
      useAgentStore.getState().confirmExecution();
    }
    expect(start.mock.calls).toEqual([["new.srt"]]);
    expect(all).not.toHaveBeenCalled();
  });
  it("does not count duplicate filenames or reuse an old resolved confirmation", async () => {
    useAgentStore.setState({ executionMode: "ask_before_execute" });
    patchActiveSlot({ pendingExecution: { stores: ["convert"], taskCounts: { convert: 9 }, taskRefs: [], timestamp: 1, resolvedAction: "dismiss" } });
    const result = await executeQueueConvert({ ...args, filePaths: ["C:/old.srt", "C:/new.srt"] });
    expect(result.data.queuedCount).toBe(1);
    expect(useAgentStore.getState().pendingExecution?.taskCounts.convert).toBe(1);
  });
  it("cannot start a removed and recreated same-name task using an old receipt", async () => {
    const result = await executeQueueConvert({ ...args, filePaths: [...args.filePaths] });
    useSubtitleConverterStore.setState({ notStartedTasks: [task("new.srt")] });
    const start = vi.spyOn(useSubtitleConverterStore.getState(), "startTask");
    expect(executeTasksInStores(["convert"], result.data.taskRefs)).toEqual({ startedCount: 0, skippedCount: 1 });
    expect(start).not.toHaveBeenCalled();
  });
  it("stops admission after asynchronous file read returns", async () => {
    const abort = new AbortController(); invoke.mockImplementation(async () => { abort.abort(); return "content"; });
    const result = await executeQueueConvert({ ...args, filePaths: [...args.filePaths] }, abort.signal);
    expect(result).toMatchObject({ success: false, data: { queuedCount: 0 } });
    expect(useSubtitleConverterStore.getState().notStartedTasks).toHaveLength(1);
  });
  it("does not scan subsequent directories after stopping", async () => {
    const abort = new AbortController();
    invoke.mockImplementation(async () => { abort.abort(); return { files: [] }; });
    expect(await executeScan({ directories: ["C:/one", "C:/two"], extensions: ["SRT"], recursive: true }, abort.signal)).toMatchObject({ success: false });
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it("retains sequential conversion scheduling without starting unrelated queued files", async () => {
    const first = await executeQueueConvert({ ...args, filePaths: ["C:/one.srt", "C:/two.srt"] });
    const start = vi.spyOn(useSubtitleConverterStore.getState(), "startTask").mockImplementation(name => {
      const state = useSubtitleConverterStore.getState();
      const selected = state.notStartedTasks.find(item => item.fileName === name)!;
      useSubtitleConverterStore.setState({ notStartedTasks: state.notStartedTasks.filter(item => item !== selected), pendingTasks: [selected] });
    });
    executeTasksInStores(["convert"], first.data.taskRefs);
    expect(start.mock.calls).toEqual([["one.srt"]]);
    useSubtitleConverterStore.setState({ pendingTasks: [] });
    expect(start.mock.calls).toEqual([["one.srt"], ["two.srt"]]);
    expect(useSubtitleConverterStore.getState().notStartedTasks.map(item => item.fileName)).toEqual(["old.srt"]);
  });
  it("does not accept a rename confirmation in the preview's creating turn", async () => {
    patchActiveSlot({ pendingNameTranslationPlan: { planId: "p", createdAt: 1, createdByUserMessageId: "u", summary: {} as never }, session: { messages: [{ id: "u", role: "user", content: "确认执行", timestamp: 1 }] } });
    const confirm = vi.spyOn(useAgentStore.getState(), "confirmNameTranslationPlan");
    expect(await executeApplyNameTranslationPlan({ planId: "p" })).toMatchObject({ success: false });
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("Agent filesystem authority from user intent", () => {
  beforeEach(() => say("先看 C:/new.srt"));
  const queued = () => useSubtitleConverterStore.getState().notStartedTasks.at(-1)!;

  it("ignores a model-invented output directory and asks with the picker", async () => {
    say("把 C:/new.srt 转成 LRC，输出到自定义目录");
    invoke.mockImplementation(async (channel: string) => channel === "select-output-directory"
      ? { canceled: false, filePaths: ["E:/chosen"] } : "1\n00:00:00,000 --> 00:00:01,000\nhello");
    const result = await executeQueueConvert({ ...args, filePaths: [...args.filePaths], outputMode: "custom", outputDir: "C:/Windows/System32" });
    expect(result.success).toBe(true);
    expect(invoke).toHaveBeenCalledWith("select-output-directory", expect.any(Object));
    expect(queued().targetFileURL).toBe("E:/chosen");
  });

  it("asks with the picker when the output directory climbs out of a typed one", async () => {
    say("把 C:/new.srt 转成 LRC，输出到D:\\Subs\\out目录");
    invoke.mockImplementation(async (channel: string) => channel === "select-output-directory"
      ? { canceled: false, filePaths: ["E:/chosen"] } : "1\n00:00:00,000 --> 00:00:01,000\nhello");
    const result = await executeQueueConvert({ ...args, filePaths: [...args.filePaths], outputMode: "custom", outputDir: "D:\\Subs\\out\\..\\..\\Private" });
    expect(result.success).toBe(true);
    expect(invoke).toHaveBeenCalledWith("select-output-directory", expect.any(Object));
    expect(queued().targetFileURL).toBe("E:/chosen");
  });

  it("accepts a directory the user typed without opening a picker", async () => {
    say("把 C:/new.srt 转成 LRC，输出到D:\\Subs\\out目录");
    const result = await executeQueueConvert({ ...args, filePaths: [...args.filePaths], outputMode: "custom", outputDir: "D:/Subs/out" });
    expect(result.success).toBe(true);
    expect(invoke).not.toHaveBeenCalledWith("select-output-directory", expect.anything());
    expect(queued().targetFileURL).toBe("D:/Subs/out");
  });

  it("creates no task when the output picker is cancelled", async () => {
    say("转换到自定义目录");
    invoke.mockImplementation(async (channel: string) => channel === "select-output-directory" ? { canceled: true, filePaths: [] } : "content");
    const result = await executeQueueConvert({ ...args, filePaths: [...args.filePaths], outputMode: "custom" });
    expect(result).toMatchObject({ success: false, error: "output_selection_cancelled" });
    expect(useSubtitleConverterStore.getState().notStartedTasks).toHaveLength(1);
  });

  it("downgrades overwrite unless the latest user message asks for it", async () => {
    say("把 C:/new.srt 转成 LRC");
    const downgraded = await executeQueueConvert({ ...args, filePaths: [...args.filePaths], conflictPolicy: "overwrite" });
    expect(downgraded.data).toMatchObject({ conflictPolicy: "index", conflictPolicyAdjusted: "overwrite_requires_explicit_user_request" });
    expect(queued().conflictPolicy).toBe("index");
    useSubtitleConverterStore.setState({ notStartedTasks: [] });
    say("转成 LRC，同名文件直接覆盖");
    const allowed = await executeQueueConvert({ ...args, filePaths: [...args.filePaths], conflictPolicy: "overwrite" });
    expect(allowed.data).not.toHaveProperty("conflictPolicyAdjusted");
    expect(queued().conflictPolicy).toBe("overwrite");
  });
});

describe("Agent input paths from user intent", () => {
  const file = (absolutePath: string) => ({ absolutePath, fileName: absolutePath.split(/[\\/]/).pop()!, extension: "SRT", size: 1, sourceDirectory: "" });
  /** A disk whose scan finds these files; everything else reads as subtitle text. */
  const disk = (...paths: string[]) => invoke.mockImplementation(async (channel: string) => channel === "scan-directory" ? { files: paths.map(file) } : "1\n00:00:00,000 --> 00:00:01,000\nhello");
  const scan = (...directories: string[]) => executeScan({ directories, extensions: ["SRT"], recursive: true });
  const batch = { batchStart: 0, batchSize: 15, conflictPolicy: "index" } as const;
  const convert = (input: object) => executeQueueConvert({ ...batch, to: "LRC", ...input } as never);
  const extract = (input: object) => executeQueueExtract({ ...batch, keep: "ZH", ...input } as never);
  const inspectPaths = vi.fn();
  const inspect = (...paths: string[]) => executeInspectRenamePaths({ paths });
  const plan = (...roots: string[]) => executeCreateNameTranslationPlan({ roots, scope: "children", targetKind: "files", includeRoots: false } as never);
  const planner = vi.fn();
  beforeEach(() => {
    vi.stubGlobal("window", { ipcRenderer: { invoke }, nameTranslation: { inspectPaths } });
    inspectPaths.mockReset().mockResolvedValue({ ok: true, data: { entries: [], rejected: [] } });
    vi.spyOn(agentNamePlan, "createAgentNamePlan").mockImplementation(planner);
    planner.mockReset().mockResolvedValue({ planId: "p", totalTargets: 0, previewLimit: 20, itemsPreview: [],
      readyCount: 0, blockedCount: 0, skippedCount: 0, unchangedCount: 0, warnings: [], applyable: false });
  });
  /** Every tool that takes a path from the model, with the code it refuses with. */
  const tools: [string, (path: string) => Promise<{ success: boolean; error?: string }>, string][] = [
    ["scan_subtitle_files", (path) => scan(path), "scan_path_not_typed"],
    ["queue_subtitle_convert", (path) => convert({ filePaths: [path] }), "convert_path_not_typed"],
    ["queue_subtitle_extract", (path) => extract({ filePaths: [path] }), "extract_path_not_typed"],
    ["inspect_rename_paths", (path) => inspect(path), "rename_path_not_typed"],
    ["create_name_translation_plan", (path) => plan(path), "rename_path_not_typed"],
  ];
  const untouched = () => { expect(invoke).not.toHaveBeenCalled(); expect(inspectPaths).not.toHaveBeenCalled(); expect(planner).not.toHaveBeenCalled(); };

  it.each(tools)("%s refuses paths the user did not type, before touching the disk", async (_name, call, error) => {
    say("处理 D:/Videos/私人/a.srt 和 D:/Subs 里的字幕");
    useAgentStore.getState().addMessage({ id: "reply", role: "assistant", content: "接着处理 E:/Private/a.srt", timestamp: 2 });
    useAgentStore.getState().addMessage({ id: "event", role: "user", content: "E:/Private/a.srt", timestamp: 3, event: { kind: "action_completed" } });
    for (const path of ["E:/Private/a.srt", "D:/Videos/other.srt", "D:/Videos", "D:/Subs/../Private/a.srt", "D:\\Subs\\..\\a.srt", "D:/Subs/./a.srt"]) {
      expect(await call(path), path).toMatchObject({ success: false, error });
    }
    untouched();
    expect(actionErrorMessage(error, ((key: string) => key) as never)).toBe("home:action_error_path_not_typed");
  });
  it.each(tools)("%s accepts a typed path and what is inside it", async (_name, call) => {
    say("处理`D:\\Videos\\私人\\a.srt`和D:/Subs里的字幕");
    disk();
    for (const path of ["D:/Videos/私人/a.srt", "D:/Subs/第一季/b.srt"]) expect(await call(path), path).toMatchObject({ success: true });
  });
  it.each(tools)("%s does not take another session's typed path", async (_name, call, error) => {
    say("处理 D:/Subs/a.srt");
    useTestSession("another-session");
    expect(await call("D:/Subs/a.srt")).toMatchObject({ success: false, error });
    untouched();
  });
  it.each(tools)("%s accepts the output folder chosen on a tool page, and nothing beside it", async (_name, call, error) => {
    say("把刚才的结果再处理一下");
    useSubtitleConverterStore.setState({ outputMode: "custom", outputURL: "E:\\输出" });
    useSubtitleExtractorStore.setState({ outputMode: "custom", outputURL: "F:/kept" });
    disk();
    for (const path of ["E:/输出/a.srt", "F:/kept/b.srt"]) expect(await call(path), path).toMatchObject({ success: true });
    for (const path of ["E:/a.srt", "E:/输出2/a.srt", "E:/输出/../a.srt"]) expect(await call(path), path).toMatchObject({ success: false, error });
    useSubtitleConverterStore.setState({ outputMode: "source" });
    expect(await call("E:/输出/a.srt")).toMatchObject({ success: false, error });
  });
  it("refuses the whole call when one of several paths was not typed", async () => {
    say("处理 D:/Subs 里的字幕");
    expect(await scan("D:/Subs", "D:/Private")).toMatchObject({ success: false, error: "scan_path_not_typed" });
    expect(await convert({ filePaths: ["D:/Subs/a.srt", "D:/Private/b.srt"] })).toMatchObject({ success: false, error: "convert_path_not_typed" });
    expect(await extract({ filePaths: ["D:/Subs/a.srt", "D:/Private/b.srt"] })).toMatchObject({ success: false, error: "extract_path_not_typed" });
    expect(await inspect("D:/Subs", "D:/Private")).toMatchObject({ success: false, error: "rename_path_not_typed" });
    expect(await plan("D:/Subs", "D:/Private")).toMatchObject({ success: false, error: "rename_path_not_typed" });
    untouched();
  });
  it.each([["convert", convert, "convert_path_not_typed"], ["extract", extract, "extract_path_not_typed"]] as const)("%s queues scanned files by scanId or by path, also after the page's folder changed", async (_name, queue, error) => {
    useSubtitleConverterStore.setState({ outputMode: "custom", outputURL: "E:/输出" });
    disk("E:\\输出\\a.srt", "E:\\输出\\b.srt");
    const scanned = await scan("E:/输出");
    useSubtitleConverterStore.setState({ outputMode: "source", outputURL: "" });
    expect(await queue({ filePaths: ["E:/输出/a.srt"] })).toMatchObject({ success: true, data: { queuedCount: 1 } });
    expect(await queue({ scanId: scanned.data.scanId, batchStart: 1 })).toMatchObject({ success: true, data: { queuedCount: 1 } });
    // Only what was found, not whatever else is there.
    expect(await queue({ filePaths: ["E:/输出/c.srt"] })).toMatchObject({ success: false, error });
    expect(await queue({ filePaths: ["E:/输出/../输出/a.srt"] })).toMatchObject({ success: false, error });
    useTestSession("another-session");
    expect(await queue({ filePaths: ["E:/输出/b.srt"] })).toMatchObject({ success: false, error });
    expect(await queue({ scanId: scanned.data.scanId })).toMatchObject({ success: false });
  });
  it("translates the names beside a typed file when the user asks for its folder", async () => {
    say("翻译 D:/番剧/01.mkv 的文件名");
    expect(await plan("D:/番剧")).toMatchObject({ success: false, error: "rename_path_not_typed" });
    say("它所在文件夹里的也一起");
    expect(await inspect("D:/番剧")).toMatchObject({ success: true });
    expect(await plan("D:/番剧")).toMatchObject({ success: true });
    expect(await plan("D:/")).toMatchObject({ success: false, error: "rename_path_not_typed" });
    // Reading file contents is not part of that request.
    expect(await convert({ filePaths: ["D:/番剧/02.srt"] })).toMatchObject({ success: false, error: "convert_path_not_typed" });
  });
});
