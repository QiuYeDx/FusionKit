import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import useAgentStore from "@/store/agent/useAgentStore";
import { useTestSession } from "@/store/agent/agent-store-test-utils";
import { DEFAULT_MEDIA_CONVERTER_PREFERENCES, useMediaConverterPreferences } from "@/store/tools/media/useMediaConverterPreferences";
import type { AgentPlan } from "@/media-converter/contract";
import { mediaAgentTools } from "./media-tools";
import { modernAgentTools } from "./modern-tools";
import { usePreparedActionsStore } from "./prepared-actions";

const api = { supported: true, platform: "win32", agentInspect: vi.fn(), agentPlan: vi.fn(), agentStart: vi.fn(), agentTasks: vi.fn() };
const originalWindow = globalThis.window;
const setSession = (id: string) => useTestSession(id);
async function call(name: keyof typeof mediaAgentTools, args: unknown): Promise<any> {
  const execute = mediaAgentTools[name].execute as (input: unknown, options: unknown) => Promise<unknown>;
  return execute(args, { toolCallId: "call", messages: [] });
}
const say = (content: string, extra: object = {}) => useAgentStore.getState().addMessage({ id: `m-${Math.random()}`, role: "user", content, timestamp: 1, ...extra } as never);
const actions = () => usePreparedActionsStore.getState().actions;
const FILE = "D:/Videos/a.mov";
const plan = (change: Partial<AgentPlan> = {}): AgentPlan => ({ status: "ok", planId: "plan-1", directory: null, skipped: [], rejected: [],
  settings: { task: "compress", tier: "balanced", codec: "hevc", container: "auto", maxShortSide: null, useGpuForAv1: false, discardIfNotSmaller: true },
  files: [{ path: FILE, outputs: [{ fileName: "a-compressed.mp4", container: "mp4" }], remuxOnly: false, losses: [], replaces: [] }], ...change });

beforeEach(() => {
  vi.clearAllMocks(); usePreparedActionsStore.setState({ actions: [] }); setSession(`media-${Math.random()}`); api.supported = true;
  useAgentStore.setState({ executionMode: "queue_only" });
  useMediaConverterPreferences.setState({ ...structuredClone(DEFAULT_MEDIA_CONVERTER_PREFERENCES), conflict: "number" });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mediaConverter: api } });
  api.agentPlan.mockResolvedValue({ ok: true, value: plan() });
  api.agentStart.mockResolvedValue({ ok: true, value: { status: "ok", tasks: [{ taskId: "t1", path: FILE }], rejected: [] } });
});
afterEach(() => { setSession(`cleanup-${Math.random()}`); Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow }); });

describe("prepare_media_conversion", () => {
  it("makes a card from what the user typed and queues only once they confirm", async () => {
    say(`把 ${FILE} 压缩一下`);
    const result = await call("prepare_media_conversion", { task: "compress", paths: [FILE] });
    expect(result).toMatchObject({ success: true, data: { executionStatus: "prepared", appliedSettings: { quality: { value: "balanced", source: "tool_page" }, codec: { value: "hevc", source: "default" }, conflict: { value: "indexed", source: "default" } } } });
    expect(actions()[0]).toMatchObject({ status: "ready", toolKey: "mediaConverter", summaryKey: "home:prepared_media_compress_summary",
      summaryValues: { count: 1, quality: "balanced", codec: "hevc" }, preparationReceipt: { items: [{ name: "a.mov", status: "ready" }] } });
    expect(api.agentStart).not.toHaveBeenCalled();
    await usePreparedActionsStore.getState().confirmAction(actions()[0].id);
    expect(api.agentStart).toHaveBeenCalledOnce();
    expect(api.agentStart).toHaveBeenCalledWith({ planId: "plan-1", accepted: { replaceExisting: true, losses: true } });
    expect(actions()[0]).toMatchObject({ status: "completed", result: { executionStatus: "queued", tasks: [{ taskId: "t1" }], receipt: { phase: "submission", successCount: 1 } } });
  });

  it("refuses paths and folders the user did not type, whoever else mentioned them, and traversal out of one they did", async () => {
    say("压缩 D:/Videos 里的视频");
    useAgentStore.getState().addMessage({ id: "other", role: "assistant", content: "E:/Secret/b.mov", timestamp: 2 } as never);
    say("[event] F:/Event/c.mov", { event: { kind: "action_completed" } });
    for (const input of [{ paths: ["E:/Secret/b.mov"] }, { paths: ["F:/Event/c.mov"] }, { paths: [FILE, "D:/Other/a.mov"] }, { paths: [FILE], outputDirectory: "E:/out" }]) {
      expect(await call("prepare_media_conversion", { task: "compress", ...input }), JSON.stringify(input)).toMatchObject({ success: false, error: "media_path_not_typed" });
    }
    expect(await call("prepare_media_conversion", { task: "compress", paths: ["D:/Videos/../Secret/b.mov"] })).toMatchObject({ success: false, error: "invalid_tool_arguments" });
    expect(await call("inspect_media_files", { paths: ["E:/Secret/b.mov"] })).toMatchObject({ success: false, error: "media_path_not_typed" });
    expect(api.agentPlan).not.toHaveBeenCalled(); expect(api.agentInspect).not.toHaveBeenCalled(); expect(actions()).toEqual([]);
    expect(await call("prepare_media_conversion", { task: "compress", paths: [FILE] })).toMatchObject({ success: true });
  });

  it("overwrites only when the latest message asks for it, and then always shows the card", async () => {
    useAgentStore.setState({ executionMode: "auto_execute" });
    say(`把 ${FILE} 转成 mkv，同名文件直接覆盖`);
    say("开始吧");
    const input = { task: "convert", format: "mkv", paths: [FILE], conflict: "overwrite" };
    expect(await call("prepare_media_conversion", input)).toMatchObject({ success: false, error: "media_overwrite_not_requested" });
    say("同名文件直接覆盖");
    api.agentPlan.mockResolvedValue({ ok: true, value: plan({ settings: { task: "convert", target: "mkv", preferRemux: true, tier: "balanced" }, files: [{ ...plan().files[0], replaces: ["a.mkv"] }] }) });
    expect(await call("prepare_media_conversion", input)).toMatchObject({ success: true, data: { executionStatus: "prepared", replaces: ["a.mkv"] } });
    expect(api.agentPlan).toHaveBeenCalledWith(expect.objectContaining({ conflict: "overwrite" }));
    expect(actions()[0]).toMatchObject({ status: "ready", requiresConfirmation: true,
      media: { replaces: ["a.mkv"], replacementPaths: ["D:/Videos/a.mkv"] } });
    expect(api.agentStart).not.toHaveBeenCalled();
  });

  it("submits by itself in auto mode, unless something would be lost", async () => {
    useAgentStore.setState({ executionMode: "auto_execute" });
    say(`压缩 ${FILE}`);
    expect(await call("prepare_media_conversion", { task: "compress", paths: [FILE] })).toMatchObject({ success: true, data: { executionStatus: "submitted", result: { tasks: [{ taskId: "t1" }] } } });
    for (const loss of ["hdr_tonemapped", "lossy_to_lossless"] as const) {
      api.agentPlan.mockResolvedValue({ ok: true, value: plan({ files: [{ ...plan().files[0], losses: [loss] }] }) });
      expect(await call("prepare_media_conversion", { task: "compress", paths: [FILE] })).toMatchObject({ success: true, data: { executionStatus: "prepared", losses: [{ name: "a.mov", losses: [loss] }] } });
      expect(actions().at(-1)).toMatchObject({ status: "ready", requiresConfirmation: true, media: { losses: [{ code: loss, count: 1 }] } });
    }
    expect(api.agentStart).toHaveBeenCalledOnce();
  });

  it("follows the page for what the user did not say, but never its overwrite", async () => {
    useMediaConverterPreferences.setState({ compress: { ...DEFAULT_MEDIA_CONVERTER_PREFERENCES.compress, tier: "size", codec: "av1", maxShortSide: 720 }, output: { mode: "directory", directory: { id: "dir-1", displayName: "out" } }, conflict: "overwrite" });
    say(`压缩 ${FILE}，存到 D:/Out`);
    await call("prepare_media_conversion", { task: "compress", paths: [FILE], quality: "quality" });
    expect(api.agentPlan).toHaveBeenLastCalledWith({ paths: [FILE], recursive: false, conflict: "number", output: { mode: "known", directoryId: "dir-1" },
      settings: { task: "compress", tier: "quality", codec: "av1", container: "auto", maxShortSide: 720, useGpuForAv1: false, discardIfNotSmaller: true } });
    await call("prepare_media_conversion", { task: "compress", paths: [FILE], outputDirectory: "D:/Out" });
    expect(api.agentPlan).toHaveBeenLastCalledWith(expect.objectContaining({ output: { mode: "path", directory: "D:/Out" } }));
  });

  it("keeps a one-off size budget and track selection out of unrelated agent jobs", async () => {
    useMediaConverterPreferences.setState({
      compress: { ...DEFAULT_MEDIA_CONVERTER_PREFERENCES.compress, targetBytes: 50_000_000 },
      extract: { ...DEFAULT_MEDIA_CONVERTER_PREFERENCES.extract, selection: { kind: "indices", indices: [3] } },
    });
    say(`压缩 ${FILE}，再提取音频`);
    await call("prepare_media_conversion", { task: "compress", paths: [FILE] });
    expect(api.agentPlan.mock.calls.at(-1)![0].settings).not.toHaveProperty("targetBytes");
    await call("prepare_media_conversion", { task: "extract_audio", paths: [FILE] });
    expect(api.agentPlan.mock.calls.at(-1)![0].settings).not.toHaveProperty("selection");
  });

  it("voids the card with its session and says when a plan is too old or a file changed", async () => {
    say(`压缩 ${FILE}`);
    await call("prepare_media_conversion", { task: "compress", paths: [FILE] });
    api.agentStart.mockResolvedValueOnce({ ok: true, value: { status: "refused", code: "plan_expired" } });
    await usePreparedActionsStore.getState().confirmAction(actions()[0].id);
    expect(actions()[0]).toMatchObject({ status: "failed", error: "media_plan_expired" });
    await call("prepare_media_conversion", { task: "compress", paths: [FILE] });
    api.agentStart.mockResolvedValueOnce({ ok: true, value: { status: "ok", tasks: [], rejected: [{ path: FILE, code: "input_changed" }] } });
    await usePreparedActionsStore.getState().confirmAction(actions().at(-1)!.id);
    expect(actions().at(-1)).toMatchObject({ status: "failed", error: "nothing_to_convert", result: { receipt: { failureCount: 1, items: [{ error: "input_changed" }] } } });
    await call("prepare_media_conversion", { task: "compress", paths: [FILE] });
    const last = actions().at(-1)!.id, calls = api.agentStart.mock.calls.length;
    setSession("another");
    await usePreparedActionsStore.getState().confirmAction(last);
    expect(api.agentStart).toHaveBeenCalledTimes(calls);
  });
});

describe("where the converter does not run", () => {
  it("answers platform_unsupported, makes no card, and says so in the capability list", async () => {
    api.supported = false;
    say(`压缩 ${FILE}`);
    for (const [name, args] of [["prepare_media_conversion", { task: "compress", paths: [FILE] }], ["inspect_media_files", { paths: [FILE] }], ["get_media_tasks", {}]] as const) {
      expect(await call(name, args), name).toMatchObject({ success: false, error: "platform_unsupported", data: { hint: expect.stringContaining("Windows") } });
    }
    expect(actions()).toEqual([]);
    const listed = await (modernAgentTools.list_agent_capabilities.execute as any)({}, { toolCallId: "x", messages: [] });
    expect(listed.data.tools.find((item: any) => item.toolKey === "mediaConverter")).toMatchObject({ available: false });
  });
});
