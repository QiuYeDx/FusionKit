export const LOCAL_SUBTITLE_TRANSCRIBER_ROUTE =
  "/tools/subtitle/local-transcriber" as const;

export const REALTIME_SUBTITLES_ROUTE = "/tools/subtitle/realtime" as const;

export const MEDIA_CONVERTER_ROUTE = "/tools/media/converter" as const;

export const VIDEO_TRIMMER_ROUTE = "/tools/media/trimmer" as const;
export const AUDIO_EDITOR_ROUTE = "/tools/media/editor" as const;
export const AUDIO_RECORDER_ROUTE = "/tools/media/recorder" as const;
export const SCREEN_RECORDER_ROUTE = "/tools/media/screen-recorder" as const;

export const ToolNameMap: { [key: string]: string } = {
  "/tools/translation-knowledge": "knowledge:title",
  "/tools/subtitle/studio": "studio:title",
  "/tools/subtitle/translator": "menu.subtitle.translator",
  "/tools/subtitle/converter": "menu.subtitle.converter",
  "/tools/subtitle/extractor": "menu.subtitle.extractor",
  [LOCAL_SUBTITLE_TRANSCRIBER_ROUTE]: "menu.subtitle.local_transcriber",
  [REALTIME_SUBTITLES_ROUTE]: "menu.subtitle.realtime",
  "/tools/rename/name-translator": "menu.rename.name_translator",
  "/tools/text/translator": "menu.text.translator",
  [MEDIA_CONVERTER_ROUTE]: "menu.media.converter",
  [VIDEO_TRIMMER_ROUTE]: "menu.media.trimmer",
  [AUDIO_EDITOR_ROUTE]: "menu.media.editor",
  [AUDIO_RECORDER_ROUTE]: "menu.media.recorder",
  [SCREEN_RECORDER_ROUTE]: "menu.media.screen_recorder",
  "/external-agent": "setting:external_agent.activity.title",
};
