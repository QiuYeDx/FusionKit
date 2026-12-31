import type { LucideIcon } from "lucide-react";
import {
  BookOpenText,
  Languages,
  RefreshCw,
  FileText,
  Edit,
  Captions,
  Clapperboard,
  FileVideoCamera,
  Mic,
  MonitorDot,
  Scissors,
  Film,
  MessageSquareText,
} from "lucide-react";
import { VIDEO_TRIMMER_ROUTE, AUDIO_EDITOR_ROUTE, AUDIO_RECORDER_ROUTE, SCREEN_RECORDER_ROUTE, LOCAL_SUBTITLE_TRANSCRIBER_ROUTE, MEDIA_CONVERTER_ROUTE, REALTIME_SUBTITLES_ROUTE } from "@/constants/router";

export type ToolKey =
  | "translationKnowledge"
  | "subtitleStudio"
  | "translator"
  | "converter"
  | "extractor"
  | "localSubtitleTranscriber"
  | "realtimeSubtitles"
  | "nameTranslator"
  | "textTranslator"
  | "mediaConverter"
  | "videoTrimmer"
  | "audioEditor"
  | "audioRecorder"
  | "screenRecorder";

export type ToolMeta = {
  id: ToolKey;
  /** CSS variable name (without var()) — defined in index.css */
  toneVar: string;
  icon: LucideIcon;
  category: "subtitle" | "rename" | "text" | "media";
  status: "stable";
  route?: string;
};

export const TOOL_META: Record<ToolKey, ToolMeta> = {
  translationKnowledge: {
    id: "translationKnowledge",
    toneVar: "--tool-text",
    icon: BookOpenText,
    category: "subtitle",
    status: "stable",
    route: "/tools/translation-knowledge",
  },
  subtitleStudio: {
    id: "subtitleStudio",
    toneVar: "--tool-text",
    icon: Captions,
    category: "subtitle",
    status: "stable",
    route: "/tools/subtitle/studio",
  },
  translator: {
    id: "translator",
    toneVar: "--tool-translator",
    icon: Languages,
    category: "subtitle",
    status: "stable",
    route: "/tools/subtitle/translator",
  },
  converter: {
    id: "converter",
    toneVar: "--tool-converter",
    icon: RefreshCw,
    category: "subtitle",
    status: "stable",
    route: "/tools/subtitle/converter",
  },
  extractor: {
    id: "extractor",
    toneVar: "--tool-extractor",
    icon: FileText,
    category: "subtitle",
    status: "stable",
    route: "/tools/subtitle/extractor",
  },
  localSubtitleTranscriber: {
    id: "localSubtitleTranscriber",
    toneVar: "--tool-local-subtitle",
    icon: Clapperboard,
    category: "subtitle",
    status: "stable",
    route: LOCAL_SUBTITLE_TRANSCRIBER_ROUTE,
  },
  realtimeSubtitles: {
    id: "realtimeSubtitles",
    toneVar: "--tool-text",
    icon: MessageSquareText,
    category: "subtitle",
    status: "stable",
    route: REALTIME_SUBTITLES_ROUTE,
  },
  nameTranslator: {
    id: "nameTranslator",
    toneVar: "--tool-rename",
    icon: Edit,
    category: "rename",
    status: "stable",
    route: "/tools/rename/name-translator",
  },
  textTranslator: {
    id: "textTranslator",
    toneVar: "--tool-text",
    icon: BookOpenText,
    category: "text",
    status: "stable",
    route: "/tools/text/translator",
  },
  mediaConverter: {
    id: "mediaConverter",
    toneVar: "--tool-media",
    icon: FileVideoCamera,
    category: "media",
    status: "stable",
    route: MEDIA_CONVERTER_ROUTE,
  },
  videoTrimmer: {
    id: "videoTrimmer", toneVar: "--tool-media", icon: Film, category: "media",
    status: "stable", route: VIDEO_TRIMMER_ROUTE,
  },
  audioEditor: {
    id: "audioEditor",
    toneVar: "--tool-media",
    icon: Scissors,
    category: "media",
    status: "stable",
    route: AUDIO_EDITOR_ROUTE,
  },
  audioRecorder: {
    id: "audioRecorder",
    toneVar: "--tool-media",
    icon: Mic,
    category: "media",
    status: "stable",
    route: AUDIO_RECORDER_ROUTE,
  },
  screenRecorder: {
    id: "screenRecorder", toneVar: "--tool-media", icon: MonitorDot, category: "media",
    status: "stable", route: SCREEN_RECORDER_ROUTE,
  },
};

export const toneCss = (meta: Pick<ToolMeta, "toneVar">) => `var(${meta.toneVar})`;

/**
 * Whether the media converter runs here: the preload's `supported`, true on Windows and on Macs
 * with Apple silicon. Elsewhere the catalog leaves the tool out, and its route, still
 * registered, explains why instead of redirecting (AC-WORKBENCH-01-2).
 */
export const isMediaConverterSupported = (): boolean =>
  typeof window !== "undefined" && window.mediaConverter?.supported === true;

/** Whether the audio recorder runs here: the preload's `supported`, true on Windows and macOS 14.2+. Elsewhere the catalog leaves the tool out and its route explains why. */
export const isAudioRecorderSupported = (): boolean =>
  typeof window !== "undefined" && window.audioRecorder?.supported === true;
