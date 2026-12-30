import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_STUDIO_TRANSCRIPTION_CONFIG } from "@/subtitle-studio/transcription/preferences-contract";
import { EXTERNAL_TOOLS } from "../catalog";
import { resetExternalConfirmations, useExternalConfirmationsStore } from "../confirmations";
import { useExternalAgentStore } from "../store";
import { useStudioPreferences } from "@/store/tools/subtitle-studio/preferences";
import { exportStudioDocument } from "./export";
import { forgetKnownRevisions } from "./studio";
import { startStudioTranscription } from "./transcription";

const controller = vi.hoisted(() => ({ state: {} as Record<string, any>, refresh: vi.fn(), batchReadiness: vi.fn(), setConfig: vi.fn(), setAutoTranslation: vi.fn(), selectMediaFromPaths: vi.fn(), enqueue: vi.fn(), removeDraft: vi.fn(), getState: vi.fn() }));
vi.mock("@/services/subtitle-studio/transcription-controller", () => ({
  getStudioTranscriptionController: () => controller,
  effectiveTranscriptionConfig: (state: any) => state.mode !== "japanese_asmr" ? state.config : { ...state.config, mode: "japanese_asmr", modelId: "anime-whisper-q8_0",
    language: "ja", taskMode: "transcribe", vadEnabled: true, windowStrategy: "fixed_v1", advanced: { beamSize: 5, temperature: 0, vadMinSilenceMs: 500, maxCueDurationMs: 7000, maxCueChars: 84, maxLineChars: 42 } },
}));

const DOC = "00000000-0000-4000-8000-000000000001";
const TRACK = "00000000-0000-4000-8000-0000000000a1";
const summary = { id: DOC, revision: 6, origin: { displayName: "Episode 01.srt", format: "srt" }, capabilities: { translate: true }, cueCount: 2, translationStatus: "complete" };
const page = { summary, offset: 0, tasks: [], cues: [], translationTracks: [{ id: TRACK, language: "zh", revision: 1, origin: "ai", agent: { name: "codex" }, entries: {} }] };
const plan = (changes: object = {}) => ({ planId: "00000000-0000-4000-8000-0000000000b1", documentId: DOC, revision: 6, fileName: "Episode 01.srt", issues: [{ code: "estimated_end", count: 1, blocking: false, confirmation: true }],
  sourceLocation: { status: "ready" }, ...changes });
const api = { listDocuments: vi.fn(), readDocumentPage: vi.fn(), planExport: vi.fn(), exportDocument: vi.fn(), listTranscriptionTasks: vi.fn() };
const originalWindow = globalThis.window;
const ctx = () => ({ sessionId: "s1", client: { name: "codex", version: "1" }, signal: new AbortController().signal });
const trust = (value: "auto" | "confirm_writes") => useExternalAgentStore.setState({ status: { enabled: true, state: "running", port: 1, trust: value, sessions: [] }, activity: {} });
const exportInput = (value: object) => EXTERNAL_TOOLS.export_studio_document.inputSchema.parse({ documentId: DOC, revision: 6, ...value }) as never;
const transcriptionInput = (value: object) => EXTERNAL_TOOLS.start_studio_transcription.inputSchema.parse({ paths: ["D:/media"], ...value }) as never;

beforeEach(() => {
  vi.clearAllMocks(); forgetKnownRevisions(); resetExternalConfirmations(); trust("auto");
  controller.batchReadiness.mockImplementation(() => {
    const { runtime, drafts } = controller.state;
    const reason = runtime?.status !== "verified" ? "runtime_not_ready" : !drafts.length ? "no_media" : null;
    return { canEnqueue: !reason, readyCount: drafts.filter((draft: any) => draft.status === "ready").length, reason };
  });
  // Cases describe the standard pipeline unless they say otherwise; the setting's own default is Japanese/ASMR.
  useStudioPreferences.setState({ agentTranscriptionMode: "standard" });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { subtitleStudio: api, externalAgent: { requestAttention: vi.fn() } } });
  api.readDocumentPage.mockResolvedValue({ ok: true, value: page });
  api.planExport.mockResolvedValue({ ok: true, value: plan() });
  api.exportDocument.mockResolvedValue({ ok: true, value: { fileName: "Episode 01.srt", revision: 6, partial: false, mode: "bilingual", incomplete: "source-fallback" } });
  controller.state = { drafts: [], selecting: false, submitting: false, runtime: { status: "verified" }, resources: [], error: null,
    config: { ...DEFAULT_STUDIO_TRANSCRIPTION_CONFIG },
    autoTranslation: { enabled: true, language: "zh", instructions: "" } };
  controller.getState.mockImplementation(() => controller.state);
});
afterEach(() => { Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow }); });

describe("export_studio_document", () => {
  it("exports the newest track bilingually next to the source with Studio's defaults, accepting confirmable losses", async () => {
    const result = await exportStudioDocument(exportInput({}), ctx());
    expect(api.planExport).toHaveBeenCalledWith({ documentId: DOC, revision: 6, options: {
      mode: "bilingual", format: "srt", trackId: TRACK, fileNameSuffix: { mode: "none" }, order: "source-first", encoding: "utf-8", bom: false, newline: "lf",
      incomplete: "source-fallback", conflictPolicy: "indexed", stripMediaExt: true, missingEnd: { mode: "next-start", finalDurationMs: 2000 } } });
    expect(api.exportDocument).toHaveBeenCalledWith(expect.objectContaining({ acceptedLosses: ["estimated_end"], destination: "source-directory" }));
    expect(result).toMatchObject({ fileName: "Episode 01.srt", acceptedLosses: [{ code: "estimated_end", count: 1 }] });
  });

  it("refuses blocked plans and unavailable source folders, and needs a translation track for target content", async () => {
    api.planExport.mockResolvedValue({ ok: true, value: plan({ issues: [{ code: "translation_missing", count: 1, blocking: true, confirmation: false }] }) });
    await expect(exportStudioDocument(exportInput({ content: "target", incomplete: "block" }), ctx())).rejects.toMatchObject({ code: "export_blocked", detail: { issues: [{ code: "translation_missing", count: 1, blocking: true }] } });
    api.planExport.mockResolvedValue({ ok: true, value: plan({ sourceLocation: { status: "missing" } }) });
    await expect(exportStudioDocument(exportInput({}), ctx())).rejects.toMatchObject({ code: "source_directory_unavailable" });
    api.readDocumentPage.mockResolvedValue({ ok: true, value: { ...page, translationTracks: [] } });
    await expect(exportStudioDocument(exportInput({ content: "target" }), ctx())).rejects.toMatchObject({ code: "no_translation_track" });
    expect(api.exportDocument).not.toHaveBeenCalled();
  });

  it("always asks before overwriting, even in auto", async () => {
    const call = exportStudioDocument(exportInput({ conflict: "overwrite", destination: "choose_location" }), ctx());
    await vi.waitFor(() => expect(useExternalConfirmationsStore.getState().requests).toHaveLength(1));
    expect(useExternalConfirmationsStore.getState().requests[0]).toMatchObject({ destructive: true, warning: "overwrite", summary: "export_choose", content: "bilingual" });
    useExternalConfirmationsStore.getState().decide(useExternalConfirmationsStore.getState().requests[0].id, false);
    await expect(call).rejects.toMatchObject({ code: "declined_by_user" });
    expect(api.exportDocument).not.toHaveBeenCalled();
  });
});

describe("start_studio_transcription", () => {
  it("refuses while the runtime is not ready or the user has drafts, touching nothing", async () => {
    controller.state = { ...controller.state, runtime: { status: "missing" } };
    await expect(startStudioTranscription(transcriptionInput({}), ctx())).rejects.toMatchObject({ code: "transcription_not_ready", detail: { reason: "runtime_not_ready" } });
    controller.state = { ...controller.state, runtime: { status: "verified" }, drafts: [{ id: "user-draft", status: "ready" }] };
    await expect(startStudioTranscription(transcriptionInput({}), ctx())).rejects.toMatchObject({ code: "transcription_drafts_pending" });
    expect(controller.selectMediaFromPaths).not.toHaveBeenCalled();
    expect(controller.removeDraft).not.toHaveBeenCalled();
  });

  it("says why a model that only recognizes cues again cannot transcribe, touching nothing", async () => {
    controller.state = { ...controller.state, runtime: { status: "verified" }, drafts: [] };
    for (const modelId of ["anime-whisper-q8_0", "belle-large-v3-turbo-zh"]) {
      await expect(startStudioTranscription(transcriptionInput({ modelId }), ctx())).rejects.toMatchObject({
        code: "transcription_model_unsupported", detail: { reason: "recognize_only", hint: expect.stringContaining("recognizes existing Studio cues") } });
    }
    expect(controller.setConfig).not.toHaveBeenCalled(); expect(controller.selectMediaFromPaths).not.toHaveBeenCalled();
  });

  it("queues the batch without automatic translation and never writes the user's settings", async () => {
    controller.selectMediaFromPaths.mockImplementation(async () => {
      controller.state = { ...controller.state, drafts: [{ id: "d1", status: "ready", displayName: "ep01.mp4" }] };
      return { matched: 1 };
    });
    controller.enqueue.mockImplementation(async () => {
      controller.state = { ...controller.state, drafts: [] };
      return { batchId: "b1", tasks: [{ taskId: "t1", displayName: "ep01.mp4", status: "queued" }] };
    });
    const result = await startStudioTranscription(transcriptionInput({ modelId: "large-v3", language: "ja" }), ctx());
    expect(controller.setConfig).not.toHaveBeenCalled();
    expect(controller.setAutoTranslation).not.toHaveBeenCalled();
    expect(controller.enqueue).toHaveBeenCalledWith({ expectedDraftIds: ["d1"], autoExport: null, mode: "standard", holdOnReview: false,
      batch: { config: expect.objectContaining({ modelId: "large-v3", language: "ja" }), autoTranslation: expect.objectContaining({ enabled: false }) } });
    expect(controller.state.autoTranslation).toMatchObject({ enabled: true, language: "zh" });
    expect(result).toMatchObject({ batchId: "b1", tasks: [{ taskId: "t1", status: "queued" }] });
  });

  it("drops its own drafts when nothing can be queued", async () => {
    controller.selectMediaFromPaths.mockImplementation(async () => {
      controller.state = { ...controller.state, drafts: [{ id: "d1", status: "failed", displayName: "bad.mp4", error: "media_unreadable" }] };
      return { matched: 1 };
    });
    await expect(startStudioTranscription(transcriptionInput({}), ctx())).rejects.toMatchObject({ code: "media_not_ready" });
    expect(controller.removeDraft).toHaveBeenCalledWith("d1");
  });

  it("stops after cancellation during media selection, leaving changed page preferences untouched", async () => {
    const abort = new AbortController();
    controller.selectMediaFromPaths.mockImplementationOnce(async () => {
      controller.state = { ...controller.state, drafts: [{ id: "mine", status: "ready", displayName: "a.wav" }],
        autoTranslation: { ...controller.state.autoTranslation, language: "en" } };
      abort.abort();
      return { matched: 1 };
    });
    await expect(startStudioTranscription(transcriptionInput({}), { ...ctx(), signal: abort.signal })).rejects.toMatchObject({ code: "cancelled" });
    expect(controller.removeDraft).toHaveBeenCalledWith("mine");
    expect(controller.enqueue).not.toHaveBeenCalled();
    expect(controller.setAutoTranslation).not.toHaveBeenCalled();
    expect(controller.state.autoTranslation.language).toBe("en");
  });

  it("runs a Japanese/ASMR batch in that mode without touching the page's model settings", async () => {
    controller.selectMediaFromPaths.mockImplementation(async () => {
      controller.state = { ...controller.state, drafts: [{ id: "d1", status: "ready", displayName: "asmr.wav" }] };
      return { matched: 1 };
    });
    controller.enqueue.mockImplementation(async () => {
      controller.state = { ...controller.state, drafts: [] };
      return { batchId: "b1", tasks: [{ taskId: "t1", displayName: "asmr.wav", status: "queued" }] };
    });
    const result = await startStudioTranscription(transcriptionInput({ mode: "japanese_asmr" }), ctx());
    // The mode derives its own config, so the page's model/language settings are never written for this batch.
    expect(controller.setConfig).not.toHaveBeenCalled();
    expect(controller.enqueue).toHaveBeenCalledWith({ expectedDraftIds: ["d1"], autoExport: null, mode: "japanese_asmr", holdOnReview: false,
      batch: expect.objectContaining({ config: expect.objectContaining({ mode: "japanese_asmr", language: "ja" }) }) });
    expect(result).toMatchObject({ batchId: "b1", mode: "japanese_asmr" });
  });

  it("uses the mode the caller names even with standard-only settings, reporting them as unused", async () => {
    controller.selectMediaFromPaths.mockImplementation(async () => { controller.state = { ...controller.state, drafts: [{ id: "d1", status: "ready" }] }; return { matched: 1 }; });
    controller.enqueue.mockImplementation(async () => ({ batchId: "b1", tasks: [{ taskId: "t1", displayName: "a.wav", status: "queued" }] }));
    // An explicit Japanese/ASMR with a standard-only argument runs Japanese/ASMR and says the argument was not used:
    // a model's imprecise argument must not fail the batch.
    const explicit = await startStudioTranscription(transcriptionInput({ mode: "japanese_asmr", modelId: "large-v3" }), ctx());
    expect(explicit).toMatchObject({ mode: "japanese_asmr", ignoredSettings: ["modelId"] });
    expect(controller.setConfig).not.toHaveBeenCalled();
    // The page may show Japanese/ASMR; no mode means the setting, and the standard-only arguments are not used.
    controller.state = { ...controller.state, drafts: [], mode: "japanese_asmr" };
    useStudioPreferences.setState({ agentTranscriptionMode: "standard" });
    const standard = await startStudioTranscription(transcriptionInput({ modelId: "large-v3" }), ctx());
    expect(standard).toMatchObject({ mode: "standard" });
    expect(controller.enqueue.mock.calls.at(-1)?.[0].batch.config).toMatchObject({ modelId: "large-v3" });
    expect(controller.setConfig).not.toHaveBeenCalled();
    // A model id does not turn a Japanese/ASMR setting into a standard batch: it is reported as unused instead.
    useStudioPreferences.setState({ agentTranscriptionMode: "japanese_asmr" });
    controller.state = { ...controller.state, drafts: [] };
    const asmr = await startStudioTranscription(transcriptionInput({ modelId: "large-v3" }), ctx());
    expect(asmr).toMatchObject({ mode: "japanese_asmr", ignoredSettings: ["modelId"] });
    expect(controller.enqueue).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "japanese_asmr" }));
  });
});
