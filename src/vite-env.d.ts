/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_APP_VERSION?: string
  readonly VITE_ELECTRON_VERSION?: string
  readonly VITE_REACT_VERSION?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

interface Window {
  translationKnowledge: import('./translation-knowledge/ipc-contract').TranslationKnowledgeApi;
  speechResources: import('./speech-resources/events').SpeechResourcesNotifications;
  nameTranslation: import('./name-translation/contract').NameTranslationRendererApi;
  longText: import('./long-text/contract').LongTextApi;
  /** Exposed on every platform; `supported` is false outside Windows. */
  mediaConverter?: import('./media-converter/contract').MediaConverterApi;
  /** Audio editing uses the bundled media runtime. */
  videoTrimmer?: import('./media-editing/contract').TrimmerApi;
  audioEditor?: import('./audio-editor/contract').EditorApi;
  audioRecorder?: import('./audio-recorder/contract').RecorderApi;
  screenRecorder?: import('./screen-recorder/contract').ScreenApi;
  realtimeSubtitles?: import('./realtime-subtitles/contract').RealtimeApi;
  webLookup: import('./web-lookup/contract').WebLookupApi;
  agentSessions?: import('./agent/session-store-contract').AgentSessionsApi;
  externalAgent?: import('./agent/external/contract').ExternalAgentApi;
  network?: import('./network/contract').NetworkApi;
  modelSetup?: import('./model-setup/contract').ModelSetupApi;
  systemSetup?: import('./system-setup/contract').SystemSetupApi;
  appUpdate?: import('./app-update/contract').AppUpdateApi;
  // expose in the `electron/preload/index.ts`
  ipcRenderer: import('../electron/preload/legacy-ipc-bridge').SafeLegacyIpcBridge
  localSubtitleApi: import('@/type/localSubtitleIpc').LocalSubtitleRendererApi
  subtitleTranslationApi: import('@/type/subtitleTranslationIpc').SubtitleTranslationRendererApi
  // expose webUtils for file path access (Electron 24+)
  electronUtils: import('@/type/nativeFileSelectionIpc').NativeFileSelectionRendererApi & {
    getPathForFile(file: File): string
  }
}
