import type { CaptureMode, ScreenErrorCode, ScreenItem, ScreenPhase, Quality, Resolution } from "@/screen-recorder/contract";

/** `screen:errors.<code>`: what a failed request or recording says. */
export const ERROR_LABELS = {
  platform_unsupported: "errors.platform_unsupported", screen_denied: "errors.screen_denied", sound_denied: "errors.sound_denied",
  mic_denied: "errors.mic_denied", mic_missing: "errors.mic_missing", invalid_request: "errors.invalid_request", busy: "errors.busy",
  not_recording: "errors.not_recording", source_missing: "errors.source_missing", capture_failed: "errors.capture_failed",
  source_ended: "errors.source_ended", output_dir_unwritable: "errors.output_dir_unwritable", disk_space_low: "errors.disk_space_low",
  runtime_unavailable: "errors.runtime_unavailable", save_failed: "errors.save_failed", nothing_chosen: "errors.nothing_chosen", frames_reduced: "warning.frames_reduced", capture_slow: "warning.capture_slow", picture_incomplete: "warning.picture_incomplete", empty_recording: "errors.empty_recording",
  not_found: "errors.not_found", file_changed: "errors.file_changed", name_taken: "errors.name_taken", rename_failed: "errors.rename_failed", trash_failed: "errors.trash_failed", unknown: "errors.unknown",
} as const satisfies Record<ScreenErrorCode, string>;

/** What a saved recording that ended early or lacks something says. */
export const WARNING_LABELS = {
  source_ended: "warning.source_ended", disk_space_low: "warning.disk_space_low", save_failed: "warning.save_failed", runtime_unavailable: "warning.runtime_unavailable",
  frames_reduced: "warning.frames_reduced", capture_slow: "warning.capture_slow", picture_incomplete: "warning.picture_incomplete",
} as const satisfies Partial<Record<ScreenErrorCode, string>>;
export const warningLabel = (code: ScreenErrorCode | null) => code && Object.hasOwn(WARNING_LABELS, code) ? WARNING_LABELS[code as keyof typeof WARNING_LABELS] : null;

export const PHASE_LABELS = {
  idle: "status.idle", starting: "status.starting", countdown: "status.countdown", recording: "status.recording", paused: "status.paused", stopping: "status.stopping",
} as const satisfies Record<ScreenPhase, string>;
export const STATUS_LABELS = { saving: "item.saving", done: "item.done", failed: "item.failed", interrupted: "item.interrupted" } as const satisfies Record<ScreenItem["status"], string>;
export const MODE_LABELS = { screen: "source.screen", window: "source.window", region: "source.region" } as const satisfies Record<CaptureMode, string>;
export const RESOLUTION_LABELS = { source: "settings.resolution_source", "1080": "settings.resolution_1080", "720": "settings.resolution_720" } as const satisfies Record<Resolution, string>;
export const QUALITY_LABELS = { small: "settings.quality_small", standard: "settings.quality_standard", high: "settings.quality_high", game: "settings.quality_game" } as const satisfies Record<Quality, string>;

/** True on macOS, where the Trash, the keys and the permission differ. */
export const isMac = (): boolean => typeof window !== "undefined" && window.screenRecorder?.platform === "darwin";
export const isWindows = (): boolean => typeof window !== "undefined" && window.screenRecorder?.platform === "win32";
export const isScreenRecorderSupported = (): boolean => typeof window !== "undefined" && window.screenRecorder?.supported === true;
