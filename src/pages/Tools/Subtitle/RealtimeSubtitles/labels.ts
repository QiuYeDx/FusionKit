import type { DisplayMode, OverlayTexts, PauseReason, RealtimeErrorCode, RealtimePhase, RealtimeStatus, Scene, SentenceSilence } from "@/realtime-subtitles/contract";
import type { SpeechLanguage, TargetLanguage } from "@/realtime-subtitles/languages";
import type { MtModel, Region } from "@/realtime-subtitles/pricing";

/** `realtime:errors.<code>`: what happened and what to do about it. */
export const ERROR_LABELS = {
  platform_unsupported: "errors.platform_unsupported", invalid_request: "errors.invalid_request", busy: "errors.busy", not_running: "errors.not_running",
  permission_denied: "errors.permission_denied", microphone_denied: "audio.device_error", capture_failed: "errors.capture_failed", capture_ended: "errors.capture_ended",
  key_missing: "errors.key_missing", key_unreadable: "errors.key_unreadable", auth: "errors.auth", balance: "errors.balance", access_denied: "errors.access_denied",
  model_unavailable: "errors.model_unavailable", rate_limited: "errors.rate_limited", network: "errors.network", proxy: "errors.proxy", server: "errors.server", rejected: "errors.rejected",
  budget_reached: "errors.budget_reached", duration_reached: "errors.duration_reached", token_limit_reached: "errors.token_limit_reached", glossary_conflict: "errors.glossary_conflict",
  task_model_missing: "errors.task_model_missing", timeout: "errors.timeout", incomplete: "errors.incomplete", nothing_to_translate: "errors.nothing_to_translate",
  nothing_to_export: "errors.nothing_to_export", save_failed: "errors.save_failed", shortcut_duplicate: "errors.shortcut_duplicate", record_changed: "errors.record_changed", studio_unavailable: "errors.studio_unavailable", unknown: "errors.unknown",
} as const satisfies Record<RealtimeErrorCode, string>;

export const PHASE_LABELS = {
  idle: "status.idle", starting: "status.starting", running: "status.running", reconnecting: "status.reconnecting", paused: "status.paused", stopping: "status.stopping",
} as const satisfies Record<RealtimePhase, string>;
/** What the status line says. */
export const statusLabel = (status: Pick<RealtimeStatus, "phase" | "standby"> | null) => status?.standby ? "status.standby" as const : PHASE_LABELS[status?.phase ?? "idle"];
export const PAUSE_LABELS = {
  user: "pause.user", duration: "pause.duration", budget: "pause.budget", connection: "pause.connection", sleep: "pause.sleep", capture: "pause.capture",
} as const satisfies Record<PauseReason, string>;

export const DISPLAY_LABELS = { bilingual: "display.bilingual", target: "display.target", source: "display.source" } as const satisfies Record<DisplayMode, string>;
export const SCENE_LABELS = { general: "scene.general", stream: "scene.stream", talk: "scene.talk" } as const satisfies Record<Scene, string>;
export const SILENCE_LABELS = { 500: "silence.fast", 800: "silence.normal", 1200: "silence.long" } as const satisfies Record<SentenceSilence, string>;
export const REGION_LABELS = { beijing: "region.beijing", singapore: "region.singapore" } as const satisfies Record<Region, string>;
export const MODEL_HINTS = { "qwen-mt-flash": "engine.flash", "qwen-mt-lite": "engine.lite", "qwen-mt-plus": "engine.plus" } as const satisfies Record<MtModel, string>;
export const LANGUAGE_LABELS = {
  auto: "language.auto", ja: "language.ja", en: "language.en", ko: "language.ko", zh: "language.zh", "zh-Hans": "language.zh_hans", "zh-Hant": "language.zh_hant",
  fr: "language.fr", de: "language.de", es: "language.es", ru: "language.ru", pt: "language.pt", it: "language.it", th: "language.th", vi: "language.vi", id: "language.id",
} as const satisfies Record<SpeechLanguage | TargetLanguage, string>;

const OVERLAY_LABELS = {
  pause: "realtime:overlay.pause", resume: "realtime:overlay.resume", stop: "realtime:overlay.stop", hide: "realtime:overlay.hide", lock: "realtime:overlay.lock", unlock: "realtime:overlay.unlock", larger: "realtime:overlay.larger", smaller: "realtime:overlay.smaller",
  microphone: "realtime:audio.microphone", waiting: "realtime:overlay.waiting", connecting: "realtime:overlay.connecting", paused: "realtime:overlay.paused", standby: "realtime:overlay.standby",
  adjust: "realtime:overlay.adjust", open: "realtime:overlay.open", closePreview: "realtime:overlay.close_preview", sampleSource1: "realtime:overlay.sample_source_1", sampleTarget1: "realtime:overlay.sample_target_1",
  sampleSource2: "realtime:overlay.sample_source_2", sampleTarget2: "realtime:overlay.sample_target_2", panelTitle: "realtime:overlay.panel_title", close: "realtime:overlay.close", look: "realtime:overlay.look",
  lookClassic: "realtime:overlay.look_classic", lookOutline: "realtime:overlay.look_outline", lookYellow: "realtime:overlay.look_yellow", lookLight: "realtime:overlay.look_light", show: "realtime:overlay.show",
  bilingual: "realtime:overlay.bilingual", target: "realtime:overlay.target", source: "realtime:overlay.source", first: "realtime:overlay.first", targetFirst: "realtime:overlay.target_first",
  sourceFirst: "realtime:overlay.source_first", size: "realtime:overlay.size", sourceSize: "realtime:overlay.source_size", color: "realtime:overlay.color", sourceColor: "realtime:overlay.source_color",
  font: "realtime:overlay.font", sans: "realtime:overlay.sans", serif: "realtime:overlay.serif", bold: "realtime:overlay.bold", edge: "realtime:overlay.edge",
  edgeNone: "realtime:overlay.edge_none", edgeShadow: "realtime:overlay.edge_shadow", edgeOutline: "realtime:overlay.edge_outline", background: "realtime:overlay.background", opacity: "realtime:overlay.opacity",
  align: "realtime:overlay.align", left: "realtime:overlay.left", center: "realtime:overlay.center", right: "realtime:overlay.right", sentences: "realtime:overlay.sentences",
  speakerMark: "realtime:speakers.mark", speakerName: "realtime:speakers.name", speakerColor: "realtime:speakers.color", speakerOff: "realtime:speakers.off",
  keep: "realtime:overlay.keep", place: "realtime:overlay.place", top: "realtime:overlay.top", middle: "realtime:overlay.middle", bottom: "realtime:overlay.bottom",
  wide: "realtime:overlay.wide", reset: "realtime:overlay.reset",
} as const satisfies Record<keyof OverlayTexts, string>;
export const overlayTexts = (t: (key: (typeof OVERLAY_LABELS)[keyof OverlayTexts]) => string): OverlayTexts =>
  Object.fromEntries(Object.entries(OVERLAY_LABELS).map(([key, label]) => [key, t(label)])) as OverlayTexts;

export const isRealtimeSupported = (): boolean => typeof window !== "undefined" && window.realtimeSubtitles?.supported === true;
export const isMac = (): boolean => typeof window !== "undefined" && window.realtimeSubtitles?.platform === "darwin";

/** Small amounts keep the digits that matter. */
export const formatMoney = (value: number, sign = "¥"): string => sign + value.toFixed(value > 0 && value < 0.1 ? 4 : value < 1 ? 3 : 2);
