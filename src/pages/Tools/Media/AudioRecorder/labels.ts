import type { TFunction } from "i18next";
import { isLossyFormat, type AutoStopReason, type CaptureSpec, type RecorderErrorCode, type RecorderPhase, type RecordingFormat, type RecordingStatus, type ShortcutAction, type ShortcutNotices } from "@/audio-recorder/contract";

/** The names formats go by everywhere; they are not translated. */
export const RECORDING_FORMAT_NAMES = {
  mp3: "MP3", flac: "FLAC", wav: "WAV", m4a: "M4A (AAC)", opus: "Opus",
} as const satisfies Record<RecordingFormat, string>;

/** A short form for list rows, where the container is enough. */
export const RECORDING_FORMAT_SHORT_NAMES = {
  mp3: "MP3", flac: "FLAC", wav: "WAV", m4a: "M4A", opus: "Opus",
} as const satisfies Record<RecordingFormat, string>;

export const FORMAT_HINT_LABELS = {
  mp3: "settings.format_hint.mp3",
  flac: "settings.format_hint.flac",
  wav: "settings.format_hint.wav",
  m4a: "settings.format_hint.m4a",
  opus: "settings.format_hint.opus",
} as const satisfies Record<RecordingFormat, string>;

/** `recorder:errors.<code>`: what a failed request or a failed recording says. */
export const ERROR_LABELS = {
  platform_unsupported: "errors.platform_unsupported",
  permission_denied: "errors.permission_denied",
  invalid_request: "errors.invalid_request",
  busy: "errors.busy",
  already_recording: "errors.already_recording",
  not_recording: "errors.not_recording",
  capture_failed: "errors.capture_failed",
  input_denied: "errors.input_denied",
  input_missing: "errors.input_missing",
  input_busy: "errors.input_busy",
  input_failed: "errors.input_failed",
  source_ended: "errors.source_ended",
  output_dir_unwritable: "errors.output_dir_unwritable",
  disk_space_low: "errors.disk_space_low",
  size_limit: "errors.size_limit",
  shortcut_conflict: "errors.shortcut_conflict",
  runtime_unavailable: "errors.runtime_unavailable",
  encode_failed: "errors.encode_failed",
  publish_failed: "errors.publish_failed",
  recovery_failed: "errors.recovery_failed",
  empty_recording: "errors.empty_recording",
  not_found: "errors.not_found",
  file_changed: "errors.file_changed",
  name_taken: "errors.name_taken",
  trash_failed: "errors.trash_failed",
  unknown: "errors.unknown",
} as const satisfies Record<RecorderErrorCode, string>;

/** What a recording that lost something says, beside its status; codes without words say nothing. */
export const WARNING_LABELS = {
  source_ended: "warning.source_ended",
  disk_space_low: "warning.disk_space_low",
  size_limit: "warning.size_limit",
} as const satisfies Partial<Record<RecorderErrorCode, string>>;

export const warningLabel = (code: RecorderErrorCode | null) =>
  code && Object.hasOwn(WARNING_LABELS, code) ? WARNING_LABELS[code as keyof typeof WARNING_LABELS] : null;

export const SHORTCUT_LABELS = {
  start: "shortcuts.action.start",
  pause: "shortcuts.action.pause",
  mark: "shortcuts.action.mark",
  stop: "shortcuts.action.stop",
  discard: "shortcuts.action.discard",
} as const satisfies Record<ShortcutAction, string>;

/** The messages the main process shows in system notifications for a shortcut, in the interface language. */
export function shortcutNotices(t: TFunction<"recorder">): ShortcutNotices {
  return {
    started: t("notice.started"), paused: t("notice.paused"), resumed: t("notice.resumed"), marked: t("notice.marked"), stopped: t("notice.stopped"),
    discardArm: t("notice.discardArm"), discarded: t("notice.discarded"), failed: t("notice.failed"),
  };
}

/** Why a recording ended by itself. */
export const AUTO_STOP_LABELS = {
  silence: "auto_stop.silence",
  duration: "auto_stop.duration",
} as const satisfies Record<AutoStopReason, string>;

/** True on macOS, where the keys, the Trash and the permission differ. */
export const isMacRecorder = (): boolean => typeof window !== "undefined" && window.audioRecorder?.platform === "darwin";

export const STATUS_LABELS = {
  encoding: "item.status.encoding",
  done: "item.status.done",
  failed: "item.status.failed",
  interrupted: "item.status.interrupted",
} as const satisfies Record<RecordingStatus, string>;

export const PHASE_LABELS = {
  idle: "record.status.idle",
  starting: "record.status.starting",
  recording: "record.status.recording",
  paused: "record.status.paused",
} as const satisfies Record<RecorderPhase, string>;

/** `44.1 kHz`, `48 kHz`. */
export const formatSampleRate = (hertz: number) => `${Number((hertz / 1000).toFixed(1))} kHz`;

/** The channel layout in words. */
function channelsLabel(t: TFunction<"recorder">, channels: number): string {
  return channels === 2 ? t("spec.stereo") : channels === 1 ? t("spec.mono") : t("spec.channels_count", { count: channels });
}

/** What was written down: `48 kHz · 16 bit · Stereo`. */
export function captureSummary(t: TFunction<"recorder">, spec: CaptureSpec): string {
  return t("spec.line", { rate: formatSampleRate(spec.sampleRate), depth: spec.bitDepth, channels: channelsLabel(t, spec.channels) });
}

/** What the system said it delivered, with a note when that had to be converted; null when it did not say. */
export function captureOriginSummary(t: TFunction<"recorder">, spec: CaptureSpec, input = false): string | null {
  const parts = [
    spec.sourceSampleRate !== null ? formatSampleRate(spec.sourceSampleRate) : null,
    spec.sourceChannels !== null ? channelsLabel(t, spec.sourceChannels) : null,
  ].filter((part): part is string => part !== null);
  if (parts.length === 0) return null;
  const converted = (spec.sourceSampleRate !== null && spec.sourceSampleRate !== spec.sampleRate) || (spec.sourceChannels !== null && spec.sourceChannels !== spec.channels);
  return t(input ? "input.spec" : "spec.system_output", { format: parts.join(" · ") }) + (converted ? t("spec.converted") : "");
}

/** The saved format in a few words: `MP3 192 kbps`, or `FLAC · Lossless` for the formats that lose nothing. */
export function savedFormatSummary(t: TFunction<"recorder">, format: RecordingFormat, bitrateKbps: number, names: Record<RecordingFormat, string> = RECORDING_FORMAT_SHORT_NAMES): string {
  return isLossyFormat(format) ? t("spec.lossy", { format: names[format], kbps: bitrateKbps }) : `${names[format]} · ${t("spec.lossless")}`;
}
