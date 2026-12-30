import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentPlan, AgentTask } from "@/media-converter/contract";
import { EXTERNAL_TOOLS } from "../catalog";
import { resetExternalConfirmations, useExternalConfirmationsStore } from "../confirmations";
import { DEFAULT_EXTERNAL_PERMISSIONS, type ExternalPermissions, type ExternalTrust } from "../contract";
import type { ActivityNote } from "../activity";
import { runExternalTool } from "../host";
import { useExternalAgentStore } from "../store";
import { EXTERNAL_TOOL_IMPLEMENTATIONS } from ".";

const api = { supported: true, platform: "win32", agentInspect: vi.fn(), agentPlan: vi.fn(), agentStart: vi.fn(), agentTasks: vi.fn(), agentCancel: vi.fn() };
const originalWindow = globalThis.window;
const requests = () => useExternalConfirmationsStore.getState().requests;
const trust = (value: ExternalTrust, permissions?: Partial<ExternalPermissions>) => useExternalAgentStore.setState({
  status: { enabled: true, state: "running", port: 1, trust: value, sessions: [], ...(permissions ? { permissions: { ...DEFAULT_EXTERNAL_PERMISSIONS, ...permissions } } : {}) }, activity: {} });
let note: ActivityNote;
const call = (tool: keyof typeof EXTERNAL_TOOLS, input: Record<string, unknown>) => {
  note = {};
  return runExternalTool({ callId: "c", sessionId: "s1", client: { name: "claude-code", version: "2" }, tool, arguments: input }, new AbortController().signal, EXTERNAL_TOOL_IMPLEMENTATIONS, note);
};
const plan = (change: Partial<AgentPlan> = {}): AgentPlan => ({ status: "ok", planId: "plan-1", directory: null, skipped: [], rejected: [],
  settings: { task: "compress", tier: "balanced", codec: "hevc", container: "auto", maxShortSide: null, useGpuForAv1: false, discardIfNotSmaller: true },
  files: [{ path: "D:\\v\\a.mov", outputs: [{ fileName: "a-compressed.mp4", container: "mp4" }], remuxOnly: false, losses: [], replaces: [] }], ...change });
const compress = { task: "compress", paths: ["D:\\v\\a.mov"] };
const decide = async (approved: boolean, options?: { allowSession?: boolean }) => {
  await vi.waitFor(() => expect(requests().some(item => item.status === "pending")).toBe(true));
  const request = requests().find(item => item.status === "pending")!;
  useExternalConfirmationsStore.getState().decide(request.id, approved, options);
  return request;
};

beforeEach(() => {
  vi.clearAllMocks(); resetExternalConfirmations(); trust("auto"); api.supported = true;
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mediaConverter: api, externalAgent: { requestAttention: vi.fn(), reportActivity: vi.fn() } } });
  api.agentPlan.mockResolvedValue({ ok: true, value: plan() });
  api.agentStart.mockResolvedValue({ ok: true, value: { status: "ok", tasks: [{ taskId: "t1", path: "D:\\v\\a.mov" }], rejected: [] } });
});
afterEach(() => { Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow }); });

describe("start_media_conversion", () => {
  it("checks first, asks with what was checked, then runs that plan", async () => {
    trust("confirm_writes");
    const pending = call("start_media_conversion", compress);
    const request = await decide(true, { allowSession: true });
    expect(request).toMatchObject({ action: "media", summary: "media_compress", group: "media_files", sessionGrant: true, destructive: false,
      values: { count: 1, quality: "balanced", codec: "hevc", maxShortSide: 0, directory: "" }, items: [{ text: "a.mov", detail: "D:\\v\\a.mov" }], media: { losses: [], replaces: [] } });
    expect(await pending).toMatchObject({ ok: true, data: { tasks: [{ taskId: "t1" }], settings: { task: "compress", quality: "balanced", codec: "hevc" }, outputDirectory: "next to each file" } });
    expect(api.agentPlan).toHaveBeenCalledWith({ paths: ["D:\\v\\a.mov"], recursive: false, output: { mode: "source" }, conflict: "number",
      settings: { task: "compress", tier: "balanced", codec: "auto", container: "auto", maxShortSide: null, useGpuForAv1: false, discardIfNotSmaller: true } });
    expect(api.agentStart).toHaveBeenCalledOnce();
    expect(api.agentStart).toHaveBeenCalledWith({ planId: "plan-1", accepted: { replaceExisting: true, losses: true } });
    expect(note).toMatchObject({ approval: "confirmed", summary: { action: "media", key: "media_compress" }, result: { conversions: 1, skipped: 0, failed: 0, replaced: 0 } });
    // Allowed for this connection: the next one runs, an overwrite still asks and cannot be allowed for the connection.
    expect(await call("start_media_conversion", { task: "convert", format: "mkv", paths: ["D:\\v\\a.mov"] })).toMatchObject({ ok: true });
    expect(note.approval).toBe("session");
    const overwriting = call("start_media_conversion", { ...compress, conflict: "overwrite" });
    expect(await decide(false)).toMatchObject({ destructive: true, sessionGrant: false });
    expect(await overwriting).toEqual({ ok: false, error: "declined_by_user" });
    expect(api.agentStart).toHaveBeenCalledTimes(2);
  });

  it("follows the same overwrite permission as the other tools, and always names what it replaced (Q-05)", async () => {
    const replacing = plan({ files: [{ ...plan().files[0], replaces: ["a-compressed.mp4"] }] });
    api.agentPlan.mockResolvedValue({ ok: true, value: replacing });
    const overwrite = { ...compress, conflict: "overwrite" };
    for (const [level, permissions] of [["confirm_writes", undefined], ["auto", undefined], ["custom", {}], ["custom", { overwrite_files: "allow", start_media_conversion: "ask" }]] as const) {
      trust(level, permissions);
      const asking = call("start_media_conversion", overwrite);
      expect(await decide(true), level).toMatchObject({ destructive: true, sessionGrant: false,
        media: { replaces: ["a-compressed.mp4"], replacementPaths: ["D:\\v\\a-compressed.mp4"] } });
      expect(await asking).toMatchObject({ ok: true, data: { replaced: ["a-compressed.mp4"] } });
    }
    const asked = requests().length;
    trust("full");
    expect(await call("start_media_conversion", overwrite)).toMatchObject({ ok: true, data: { replaced: ["a-compressed.mp4"] } });
    expect(note).toMatchObject({ approval: "full", result: { replaced: 1 } });
    trust("custom", { overwrite_files: "allow" });
    expect(await call("start_media_conversion", overwrite)).toMatchObject({ ok: true });
    expect(requests()).toHaveLength(asked);
    const started = api.agentStart.mock.calls.length;
    for (const permissions of [{ overwrite_files: "deny" }, { start_media_conversion: "deny" }] as const) {
      trust("custom", permissions);
      expect(await call("start_media_conversion", overwrite)).toEqual({ ok: false, error: "not_permitted" });
    }
    trust("read_only");
    expect(await call("start_media_conversion", compress)).toEqual({ ok: false, error: "read_only" });
    expect(api.agentStart).toHaveBeenCalledTimes(started);
  });

  it("tells what is lost, in the dialog when it asks and in the result either way", async () => {
    const files = ["a", "b"].map(name => ({ ...plan().files[0], path: `D:\\v\\${name}.mkv`, losses: ["subtitle_dropped", ...(name === "b" ? ["hdr_tonemapped"] : [])] })) as AgentPlan["files"];
    api.agentPlan.mockResolvedValue({ ok: true, value: plan({ files }) });
    api.agentStart.mockResolvedValue({ ok: true, value: { status: "ok", tasks: files.map((file, index) => ({ taskId: `t${index}`, path: file.path })), rejected: [] } });
    const losses = [{ path: "D:\\v\\a.mkv", losses: ["subtitle_dropped"] }, { path: "D:\\v\\b.mkv", losses: ["subtitle_dropped", "hdr_tonemapped"] }];
    expect(await call("start_media_conversion", compress)).toMatchObject({ ok: true, data: { losses } });
    trust("confirm_writes");
    const pending = call("start_media_conversion", compress);
    expect((await decide(true)).media).toEqual({ losses: [{ code: "subtitle_dropped", count: 2 }, { code: "hdr_tonemapped", count: 1 }], replaces: [] });
    expect(await pending).toMatchObject({ ok: true, data: { losses } });
  });

  it("asks nothing when nothing can be converted, and explains each file", async () => {
    trust("confirm_writes");
    api.agentPlan.mockResolvedValue({ ok: true, value: plan({ planId: null, files: [], skipped: [{ path: "a.mp4", reason: "already_target" }], rejected: [{ path: "b.txt", code: "no_media_streams" }] }) });
    expect(await call("start_media_conversion", compress)).toEqual({ ok: false, error: "nothing_to_convert", detail: { skipped: [{ path: "a.mp4", reason: "already_target" }], rejected: [{ path: "b.txt", code: "no_media_streams" }] } });
    api.agentPlan.mockResolvedValue({ ok: true, value: { status: "refused", code: "too_many_files", limit: 100 } });
    expect(await call("start_media_conversion", compress)).toMatchObject({ ok: false, error: "too_many_files", detail: { limit: 100 } });
    expect(requests()).toEqual([]);
  });

  it("refuses arguments the task has no use for, and any way to reach ffmpeg, before reading a file", async () => {
    const bad: [Record<string, unknown>, string][] = [
      [{ ...compress, format: "mp4" }, "format"], [{ task: "convert", paths: ["/a.mov"] }, "format"], [{ task: "convert", paths: ["/a.mov"], format: "copy" }, "format"],
      [{ task: "extract_audio", paths: ["/a.mov"], format: "mkv" }, "format"], [{ task: "convert", format: "mkv", paths: ["/a.mov"], maxShortSide: 720 }, "maxShortSide"],
      [{ ...compress, args: ["-crf", "18"] }, "args"], [{ ...compress, codec: "libx264" }, "codec"], [{ ...compress, paths: ["a.mov"] }, "paths.0"],
      [{ ...compress, paths: ["D:\\v\\..\\secret\\a.mov"] }, "paths.0"], [{ ...compress, outputDirectory: "out" }, "outputDirectory"], [{ ...compress, paths: Array(51).fill("/a.mov") }, "paths"],
    ];
    for (const [input, field] of bad) {
      const result = await call("start_media_conversion", input);
      expect(result, JSON.stringify(input)).toMatchObject({ ok: false, error: "invalid_arguments" });
      expect(JSON.stringify(result)).toContain(field);
    }
    expect(api.agentPlan).not.toHaveBeenCalled();
  });
});

const task = (change: Partial<AgentTask> = {}): AgentTask => ({ taskId: "t1", startedBy: "agent", fileName: "a.mov", folderName: "v", path: "D:\\v\\a.mov", settings: plan().settings,
  state: { status: "running", phase: "encoding" }, progress: { fraction: 0.427, processedUs: 1, writtenBytes: 1, speed: 2.345, fps: 60, etaMs: 12_400, outputIndex: 0, outputCount: 1 },
  sourceBytes: 1000, outputs: [], warnings: [], addedAt: 1, finishedAt: null, ...change });
const tasksAre = (...tasks: AgentTask[]) => api.agentTasks.mockResolvedValue({ ok: true, value: { status: "ok", total: tasks.length, tasks } });

describe("tasks", () => {
  it("checks the selected task again if it finishes while the user is deciding", async () => {
    trust("confirm_writes");
    tasksAre(task());
    const pending = call("cancel_media_task", { taskId: "t1" });
    await vi.waitFor(() => expect(requests().some(item => item.status === "pending")).toBe(true));
    tasksAre(task({ state: { status: "succeeded" }, finishedAt: 9 }));
    await decide(true);
    expect(await pending).toMatchObject({ ok: false, error: "not_running" });
    expect(api.agentCancel).not.toHaveBeenCalled();
  });

  it("does not start an approved conversion after overwrite permission changes", async () => {
    trust("confirm_writes");
    const pending = call("start_media_conversion", { ...compress, conflict: "overwrite" });
    await vi.waitFor(() => expect(requests().some(item => item.status === "pending")).toBe(true));
    trust("custom", { overwrite_files: "deny" });
    await decide(true);
    expect(await pending).toMatchObject({ ok: false, error: "not_permitted" });
    expect(api.agentStart).not.toHaveBeenCalled();
  });
  it("reports progress, outputs and why a task ended, with paths for agents' tasks only", async () => {
    tasksAre(task(), task({ taskId: "t2", state: { status: "succeeded" }, progress: null, finishedAt: 2, outputs: [{ fileName: "a-compressed.mp4", path: "D:\\v\\a-compressed.mp4", sizeBytes: 400, replaced: true }] }),
      task({ taskId: "t3", state: { status: "skipped", reason: "not_smaller" }, progress: null, finishedAt: 2 }),
      task({ taskId: "t4", startedBy: "user", path: null, fileName: "own.mov", state: { status: "failed", code: "disk_full", partial: false }, progress: null, finishedAt: 2 }));
    const result = await call("get_media_tasks", {});
    expect(result).toMatchObject({ ok: true, data: { total: 4, nextOffset: null, items: [
      { taskId: "t1", path: "D:\\v\\a.mov", status: "running", phase: "encoding", progressPercent: 42, speed: 2.35, etaSeconds: 12 },
      { taskId: "t2", status: "succeeded", outputBytes: 400, outputs: [{ path: "D:\\v\\a-compressed.mp4", sizeBytes: 400, replacedExisting: true }] },
      { taskId: "t3", status: "skipped", reason: "not_smaller" }, { taskId: "t4", startedBy: "user", name: "own.mov", folderName: "v", status: "failed", error: "disk_full" },
    ] } });
    expect((result as { data: { items: object[] } }).data.items[3]).not.toHaveProperty("path");
    expect(note.outputs).toEqual(["D:\\v\\a-compressed.mp4"]);
  });

  it("cancels an agent's task after the user agreed, and never asks about one it may not cancel", async () => {
    trust("confirm_writes");
    api.agentCancel.mockResolvedValue({ ok: true, value: { status: "ok" } });
    tasksAre(task());
    const pending = call("cancel_media_task", { taskId: "t1" });
    expect(await decide(true)).toMatchObject({ action: "media", summary: "cancel_media", group: "media_files", values: { name: "a.mov" } });
    expect(await pending).toMatchObject({ ok: true, data: { taskId: "t1", status: "cancelling" } });
    const asked = requests().length;
    tasksAre(task({ startedBy: "user", path: null }));
    expect(await call("cancel_media_task", { taskId: "t1" })).toMatchObject({ ok: false, error: "not_started_by_agent" });
    tasksAre(task({ state: { status: "succeeded" }, finishedAt: 5 }));
    expect(await call("cancel_media_task", { taskId: "t1" })).toMatchObject({ ok: false, error: "not_running" });
    tasksAre();
    expect(await call("cancel_media_task", { taskId: "t1" })).toMatchObject({ ok: false, error: "task_not_found" });
    expect(requests()).toHaveLength(asked);
    expect(api.agentCancel).toHaveBeenCalledOnce();
  });
});

describe("where the converter does not run", () => {
  it("answers platform_unsupported from every tool, asking and reading nothing", async () => {
    api.supported = false; trust("confirm_writes");
    for (const [tool, input] of [["inspect_media_files", { paths: ["/a.mov"] }], ["start_media_conversion", compress], ["get_media_tasks", {}], ["cancel_media_task", { taskId: "t1" }]] as const) {
      expect(await call(tool, input), tool).toMatchObject({ ok: false, error: "platform_unsupported", detail: { hint: expect.stringContaining("Windows") } });
    }
    expect(requests()).toEqual([]);
    for (const method of [api.agentInspect, api.agentPlan, api.agentStart, api.agentTasks, api.agentCancel]) expect(method).not.toHaveBeenCalled();
  });
});
