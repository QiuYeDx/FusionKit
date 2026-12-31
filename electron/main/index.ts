import { smokeJapaneseAsmrVad } from './subtitle-studio/transcription/native/japanese-asmr-host';
import { app, BrowserWindow, shell, ipcMain, dialog, Notification, Menu } from "electron";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import os from "node:os";
import {
  setupTranslationIPC,
  SubtitleTranslationIpcService,
} from "./translation/ipc";
import { SubtitleTranslationDirectoryCapabilityRegistry } from "./translation/directory-capability";
import { GeneratedSubtitleImportCandidateService } from "./translation/generated-import-candidate";
import { update } from "./update";
import { appMenuTemplate } from "./app-menu";
import {
  installTestWindowMode,
  resolveTestWindowMode,
  TEST_WINDOW_MODE_ENV,
} from "./test-window-mode";
import { setupPowerIPC } from "./power";
import { setupConversionIPC } from "./conversion/ipc";
import { setupExtractionIPC } from "./extraction/ipc";
import { setupNetwork } from "./network";
import { setupModelSetupIPC } from "./model-setup";
import { setupSystemSetupIPC } from "./system";
import { setupFsIPC } from "./fs/ipc";
import { setupNativeFileSelectionIPC } from "./fs/native-file-selection-ipc";
import { setupNameTranslationIPC } from "./name-translation/ipc";
import { setupWebLookupIPC } from "./web-lookup";
import { setupAgentSessionsIPC } from "./agent-sessions";
import { setupExternalAgent } from "./external-agent";
import {
  LocalSubtitleIpcService,
  LocalSubtitleOverwriteRecoveryAdmissionCoordinator,
  setupLocalSubtitleIPC,
} from "./local-subtitle/ipc";
import {
  LocalSubtitleCapabilityLeaseCoordinator,
  LocalSubtitleImportTokenRegistry,
  LocalSubtitleInputAuthorizationRegistry,
  LocalSubtitleOutputDirectoryAuthorizationRegistry,
} from "./local-subtitle/authorizations";
import {
  LocalSubtitleArtifactHandoffService,
  type LocalSubtitleTranslationImportTokenRegistry,
} from "./local-subtitle/artifact-handoff";
import { LocalSubtitleBackendResolver } from "./local-subtitle/backend-resolver";
import {
  LOCAL_SUBTITLE_WINDOWS_CUDA_PACK_DEFINITION,
} from "./local-subtitle/accelerator-manager";
import {
  createLocalSubtitleProductionBackendAttestor,
} from "./local-subtitle/backend-attestor";
import { LocalSubtitleArtifactRegistry } from "./local-subtitle/subtitle-artifact-registry";
import { LocalSubtitleExporter } from "./local-subtitle/subtitle-exporter";
import { LocalSubtitleJobIpcBridge } from "./local-subtitle/job-ipc";
import { LocalSubtitleJobManager } from "./local-subtitle/job-manager";
import { LocalSubtitleMainRuntime } from "./local-subtitle/main-runtime";
import { LocalSubtitleMediaNormalizer } from "./local-subtitle/media-normalizer";
import { createLegacySharedResources, protectLegacyResourceAdmissions } from "./local-subtitle/shared-resources";
import { createLocalSubtitleServerSession } from "./local-subtitle/server-session";
import { LocalSubtitleModelIpcBridge } from "./local-subtitle/model-ipc";
import { LocalSubtitleProductionExecutor } from "./local-subtitle/production-executor";
import { LocalSubtitleSessionIpcBridge } from "./local-subtitle/session-ipc";
import { LocalSubtitleSessionLifecycle } from "./local-subtitle/session-lifecycle";
import { LocalSubtitleSessionRegistry } from "./local-subtitle/session-registry";
import { LocalSubtitleServerSupervisor } from "./local-subtitle/server-supervisor";
import { LocalSubtitleServerAppLifecycle } from "./local-subtitle/server-app-lifecycle";
import { initializeLocalSubtitleOverwriteProductionRuntime } from "./local-subtitle/overwrite-production-runtime";
import { LocalSubtitleOverwriteRecoveryIpcBridge } from "./local-subtitle/overwrite-recovery-ipc";
import { LocalSubtitleRuntimeIpcBridge } from "./local-subtitle/runtime-ipc";
import {
  LOCAL_SUBTITLE_PUBLIC_INVOKE_CHANNELS,
  localSubtitleIpcSuccess,
} from "@/type/localSubtitleIpc";
import { registerSubtitleStudio } from "./subtitle-studio";
import { registerTranslationKnowledge } from "./translation-knowledge";
import { registerLongText } from "./long-text";
import { registerVideoTrimmer } from "./media-editing";
import { registerAudioEditor } from "./audio-editor";
import { registerMediaConverter } from "./media-converter";
import { registerAudioRecorder, isCaptureWindow } from "./audio-recorder";
import { registerScreenRecorder } from "./screen-recorder";
import { registerRealtimeSubtitles } from "./realtime-subtitles";
import { createSharedResourceApplicationShutdown, createResourceConsumerLifecycle } from "./app-shutdown";
import { SpeechResourceService } from "./speech-resources/service";
import { SPEECH_CUDA_RESOURCE_ID } from "./speech-resources/catalog";
import { cleanupSpeechResourceSessionStartupOrphans } from "./speech-resources/engine/resource-startup-cleaner";
import { createSpeechResourceSmoke, installSpeechResourceWindowBridge } from "./subtitle-studio/transcription/shared-resources";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
import { TranslationService } from "./translation/translation-service";

// The built directory structure
//
// ├─┬ dist-electron
// │ ├─┬ main
// │ │ └── index.js    > Electron-Main
// │ └─┬ preload
// │   └── index.mjs   > Preload-Scripts
// ├─┬ dist
// │ └── index.html    > Electron-Renderer
//
process.env.APP_ROOT = path.join(__dirname, "../..");

export const MAIN_DIST = path.join(process.env.APP_ROOT, "dist-electron");
export const RENDERER_DIST = path.join(process.env.APP_ROOT, "dist");
export const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL;

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL
  ? path.join(process.env.APP_ROOT, "public")
  : RENDERER_DIST;

installTestWindowMode(resolveTestWindowMode(process.env[TEST_WINDOW_MODE_ENV]));

// Disable GPU Acceleration for Windows 7
if (os.release().startsWith("6.1")) app.disableHardwareAcceleration();

// Windows resolves the running process to installer shortcuts (taskbar grouping,
// icon, notifications) through this AppUserModelID, so it must stay identical to
// `appId` in electron-builder.json / electron-builder.subtitle-studio.json.
// A mismatched bare product name let stale pinned shortcuts hijack the taskbar
// icon (FK-PIT-0199). Cannot import from the JSON builder configs here, so keep
// the literal in sync with them.
const APP_USER_MODEL_ID = "com.fusionkit.app";

if (process.platform === "win32") app.setAppUserModelId(APP_USER_MODEL_ID);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let win: BrowserWindow | null = null;
let subtitleStudio: ReturnType<typeof registerSubtitleStudio> | undefined;
let translationKnowledge: ReturnType<typeof registerTranslationKnowledge> | undefined;
let videoTrimmer: ReturnType<typeof registerVideoTrimmer> | undefined;
let audioEditor: ReturnType<typeof registerAudioEditor> | undefined;
let mediaConverter: ReturnType<typeof registerMediaConverter> | undefined;
let audioRecorder: ReturnType<typeof registerAudioRecorder> | undefined;
let screenRecorder: ReturnType<typeof registerScreenRecorder> | undefined;
let realtimeSubtitles: ReturnType<typeof registerRealtimeSubtitles> | undefined;
let localSubtitleServerLifecycle: LocalSubtitleServerAppLifecycle | undefined;
let translationService: TranslationService = new TranslationService();
const subtitleTranslationDirectoryCapabilities =
  new SubtitleTranslationDirectoryCapabilityRegistry();
const preload = path.join(__dirname, "../preload/index.mjs");
const indexHtml = path.join(RENDERER_DIST, "index.html");
const START_LOADING_PROGRESS_CHANNEL = "fusionkit-start-loading-progress";

async function createWindow() {
  win = new BrowserWindow({
    title: process.env.APP_NAME || "FusionKit",
    icon: path.join(process.env.VITE_PUBLIC, "FusionKit.ico"),
    width: 1080,
    height: 786,
    minWidth: 786,
    minHeight: 540,
    resizable: true,
    show: false,
    titleBarStyle: "hidden",
    ...(process.platform === "darwin"
      // Align the native controls with the center of the title bar's glass capsule.
      ? { trafficLightPosition: { x: 12, y: 12.5 } }
      : {}),
    webPreferences: {
      preload,
      // Warning: Enable nodeIntegration and disable contextIsolation is not secure in production
      // nodeIntegration: true,

      // Consider using contextBridge.exposeInMainWorld
      // Read more on https://www.electronjs.org/docs/latest/tutorial/context-isolation
      // contextIsolation: false,
    },
  });

  subtitleStudio?.attach(win.webContents);
  translationKnowledge?.attach(win.webContents);
  const loadingWindow = win;
  let loadingVisibilityTimer: ReturnType<typeof setTimeout> | undefined;
  let loadingVisibilityDeadline = 0;
  const stopLoadingVisibilityCheck = () => {
    if (loadingVisibilityTimer !== undefined) clearTimeout(loadingVisibilityTimer);
    loadingVisibilityTimer = undefined;
    loadingVisibilityDeadline = 0;
  };
  const startLoadingProgress = () => {
    if (loadingWindow.isDestroyed() || loadingWindow.webContents.isDestroyed()) {
      stopLoadingVisibilityCheck();
      return true;
    }
    if (!loadingWindow.isVisible()) return false;
    stopLoadingVisibilityCheck();
    loadingWindow.webContents.send(START_LOADING_PROGRESS_CHANNEL);
    return true;
  };
  const checkLoadingVisibility = () => {
    loadingVisibilityTimer = undefined;
    if (startLoadingProgress() || Date.now() >= loadingVisibilityDeadline) return;
    loadingVisibilityTimer = setTimeout(checkLoadingVisibility, 50);
  };

  // A reload can finish while the native window is hidden. Its dom-ready
  // handler cannot start the loader yet, so later shows need a fresh signal.
  win.on("show", startLoadingProgress);
  win.once("ready-to-show", () => {
    if (!win || win.isDestroyed()) return;

    win.show();
  });

  win.webContents.on("dom-ready", () => {
    // Native show notifications can be omitted during a quick hide/reload/show
    // on macOS. Only a hidden loading window needs this short, bounded check.
    stopLoadingVisibilityCheck();
    loadingVisibilityDeadline = Date.now() + 5000;
    checkLoadingVisibility();
  });
  win.webContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) stopLoadingVisibilityCheck();
  });
  win.once("closed", stopLoadingVisibilityCheck);

  if (VITE_DEV_SERVER_URL) {
    // #298
    win.loadURL(VITE_DEV_SERVER_URL);
    // Open devTool if the app is not packaged
    // win.webContents.openDevTools(); // 暂时注释
  } else {
    win.loadFile(indexHtml);

    // 生产环境：禁用刷新和开发者工具快捷键
    win.webContents.on("before-input-event", (event, input) => {
      const isCtrlOrCmd = input.control || input.meta;

      // 禁止刷新: F5, Ctrl/Cmd+R, Ctrl/Cmd+Shift+R
      if (input.key === "F5") {
        event.preventDefault();
        return;
      }
      if (isCtrlOrCmd && input.key.toLowerCase() === "r") {
        event.preventDefault();
        return;
      }

      // 禁止开发者工具: F12, Ctrl/Cmd+Shift+I
      if (input.key === "F12") {
        event.preventDefault();
        return;
      }
      if (isCtrlOrCmd && input.shift && input.key.toLowerCase() === "i") {
        event.preventDefault();
        return;
      }
    });

    // 不带刷新/开发者工具的菜单。macOS 必须保留编辑菜单，否则 ⌘C/⌘V 等按键全部失效
    Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate(process.platform, app.getPreferredSystemLanguages()[0] ?? app.getLocale())));
  }

  // Test actively push message to the Electron-Renderer
  win.webContents.on("did-finish-load", () => {
    win?.webContents.send("main-process-message", new Date().toLocaleString());
  });

  // Make all links open with the browser, not with the application
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https:")) shell.openExternal(url);
    return { action: "deny" };
  });

  // Auto update
  if (win) {
    update(win, {
      prepareQuitAndInstall: () =>
        localSubtitleServerLifecycle?.prepareUpdateInstall() ??
        Promise.resolve(),
    });
  }
}

app.whenReady().then(async () => {
  // Saved proxy and download-source settings apply before anything connects.
  const network = setupNetwork({ userDataPath: app.getPath("userData") });
  await network.ready;
  const localSubtitleManagedResourceRoot = path.join(
    app.getPath("userData"),
    "local-subtitle",
  );
  const localSubtitleResourceEnvironment = app.isPackaged
    ? ({ mode: "packaged", resourcesPath: process.resourcesPath } as const)
    : ({
        mode: "development",
        appRoot: process.env.APP_ROOT!,
      } as const);
  const speechResourceSmoke = createSpeechResourceSmoke({
    managedResourceRoot: path.join(app.getPath("userData"), "speech-resources"),
    sessionRoot: path.join(app.getPath("userData"), "speech-resource-smoke"),
    environment: localSubtitleResourceEnvironment,
  });
  const speechResources = new SpeechResourceService({ userDataRoot: app.getPath("userData"),
    smokeModel: speechResourceSmoke.smokeModel, smokeVad: speechResourceSmoke.smokeVad, smokeAsmrVad: smokeJapaneseAsmrVad, ...network.speechDownloads });
  // A failed migration remains visible through status; consumers cannot use uninitialized resources.
  const speechResourcesInitialized = await speechResources.initialize().then(() => true, () => {
    console.error("Shared speech resource initialization failed."); return false;
  });
  if (speechResourcesInitialized) await cleanupSpeechResourceSessionStartupOrphans({ managedResourceRoot: localSubtitleManagedResourceRoot });
  const detachSpeechResources = installSpeechResourceWindowBridge({ service: speechResources, ipc: ipcMain,
    getWindow: () => win, rendererUrl: VITE_DEV_SERVER_URL || pathToFileURL(indexHtml).href });
  try { subtitleStudio = registerSubtitleStudio(speechResources, () => {
    if (!translationKnowledge) throw new Error('Translation knowledge unavailable');
    return translationKnowledge.readForExecution();
  }); }
  catch { console.error("Subtitle Studio initialization failed."); }
  try { translationKnowledge = registerTranslationKnowledge(); }
  catch { console.error("Translation knowledge initialization failed."); }
  try { registerLongText({ getWindow: () => win, readKnowledge: () => {
    if (!translationKnowledge) throw new Error('Translation knowledge unavailable');
    return translationKnowledge.readForExecution();
  } }); }
  catch { console.error("Long text translator initialization failed."); }
  try { mediaConverter = registerMediaConverter({ getWindow: () => win, environment: localSubtitleResourceEnvironment,
    capturing: () => audioRecorder?.capturing?.() ?? false,
    userDataPath: app.getPath("userData"), platform: process.platform }); }
  catch { console.error("Media converter initialization failed."); }
  try { audioRecorder = registerAudioRecorder({ getWindow: () => win, environment: localSubtitleResourceEnvironment,
    userDataPath: app.getPath("userData"), platform: process.platform,
    hostPreloadPath: path.join(__dirname, "../preload/audio-recorder-host.mjs"),
    loadHostPage: (window) => VITE_DEV_SERVER_URL
      ? window.loadURL(new URL("audio-recorder-host.html", VITE_DEV_SERVER_URL).href)
      : window.loadFile(path.join(RENDERER_DIST, "audio-recorder-host.html")),
    addToConverter: (filePath) => mediaConverter?.addRecording(filePath) ?? Promise.resolve(null) }); }
  catch { console.error("Audio recorder initialization failed."); }
  try { screenRecorder = registerScreenRecorder({ getWindow: () => win, environment: localSubtitleResourceEnvironment,
    userDataPath: app.getPath("userData"), preloadDirectory: path.join(__dirname, "../preload"),
    loadPage: (window, page) => VITE_DEV_SERVER_URL
      ? window.loadURL(new URL(page, VITE_DEV_SERVER_URL).href)
      : window.loadFile(path.join(RENDERER_DIST, page)),
    addToConverter: (filePath) => mediaConverter?.addRecording(filePath) ?? Promise.resolve(null) }); }
  catch { console.error("Screen recorder initialization failed."); }
  try { realtimeSubtitles = registerRealtimeSubtitles({ getWindow: () => win, openWindow: showMainWindow, userDataPath: app.getPath("userData"),
    preloadDirectory: path.join(__dirname, "../preload"),
    loadPage: (window, page) => VITE_DEV_SERVER_URL
      ? window.loadURL(new URL(page, VITE_DEV_SERVER_URL).href)
      : window.loadFile(path.join(RENDERER_DIST, page)) }); }
  catch { console.error("Realtime subtitles initialization failed."); }
  const studioForEditor = (id: string, file: string) => {
    if (!subtitleStudio || !win || win.isDestroyed()) throw new Error('Studio unavailable');
    return subtitleStudio.forEditor(win.webContents, id, file);
  };
  try { videoTrimmer = registerVideoTrimmer({ studioForEditor, convert: file => mediaConverter?.addRecording(file) ?? Promise.resolve(null),
    getWindow: () => win, environment: localSubtitleResourceEnvironment,
    userDataPath: app.getPath("userData"), capturing: () => audioRecorder?.capturing?.() ?? false }); }
  catch { console.error("Video trimmer initialization failed."); }
  try { audioEditor = registerAudioEditor({ studioForEditor, getWindow: () => win, environment: localSubtitleResourceEnvironment,
    userDataPath: app.getPath("userData"), recording: id => audioRecorder?.publishedPath?.(id) ?? null,
    recordingMix: id => audioRecorder?.publishedMix?.(id),
    capturing: () => audioRecorder?.capturing?.() ?? false,
    convert: file => mediaConverter?.addRecording(file) ?? Promise.resolve(null) }); }
  catch { console.error("Audio editor initialization failed."); }
  const localSubtitleInputAuthorizations =
    new LocalSubtitleInputAuthorizationRegistry();
  const localSubtitleOutputAuthorizations =
    new LocalSubtitleOutputDirectoryAuthorizationRegistry();
  const localSubtitleCapabilityLeases =
    new LocalSubtitleCapabilityLeaseCoordinator(
      localSubtitleInputAuthorizations,
      localSubtitleOutputAuthorizations,
    );
  const localSubtitleArtifacts = new LocalSubtitleArtifactRegistry({
    revealFile: (filePath) => shell.showItemInFolder(filePath),
  });
  const localSubtitleImportTokens: LocalSubtitleTranslationImportTokenRegistry =
    new LocalSubtitleImportTokenRegistry();
  const localSubtitleArtifactHandoffs =
    new LocalSubtitleArtifactHandoffService(
      localSubtitleArtifacts,
      localSubtitleImportTokens,
    );
  const localSubtitleMediaNormalizer = new LocalSubtitleMediaNormalizer({
    environment: localSubtitleResourceEnvironment,
    managedResourceRoot: localSubtitleManagedResourceRoot,
    inputAuthorizations: localSubtitleInputAuthorizations,
  });
  const localSubtitleBackendAttestor =
    createLocalSubtitleProductionBackendAttestor();
  const localSubtitleServerSupervisor = new LocalSubtitleServerSupervisor({
    managedResourceRoot: speechResources.managedResourceRoot,
    dependencies: {
      verifyBackend: localSubtitleBackendAttestor.verifyBackend,
      createSession: () => createLocalSubtitleServerSession(localSubtitleManagedResourceRoot),
    },
  });
  const localSubtitleSessionRegistry = new LocalSubtitleSessionRegistry();
  let localSubtitleJobManager: LocalSubtitleJobManager | undefined;
  const localSubtitleResourceConsumer = createResourceConsumerLifecycle({
    shutdown: reason => localSubtitleMainRuntime.shutdown(reason),
    isResourceBusy: (resourceId) =>
      Boolean(
        localSubtitleJobManager?.isManagedModelBusy(resourceId) ||
        localSubtitleJobManager?.isManagedVadBusy(resourceId) ||
        localSubtitleJobManager?.isManagedAcceleratorBusy(resourceId) ||
        (resourceId === SPEECH_CUDA_RESOURCE_ID && localSubtitleJobManager?.isManagedAcceleratorBusy(LOCAL_SUBTITLE_WINDOWS_CUDA_PACK_DEFINITION.resourceId)) ||
        localSubtitleServerSupervisor.isManagedAcceleratorBusy(resourceId) ||
        localSubtitleServerSupervisor.snapshot.modelId === resourceId ||
        localSubtitleServerSupervisor.snapshot.vadModelId === resourceId,
      ),
  });
  const localSubtitleModelManager = createLegacySharedResources({ service: speechResources, registry: localSubtitleSessionRegistry,
    isResourceBusy: localSubtitleResourceConsumer.isResourceBusy });
  await localSubtitleModelManager.initialize().catch(() => undefined);
  const resolveLocalSubtitleCudaAccelerator = (signal?: AbortSignal) =>
    localSubtitleModelManager.resolveManagedAccelerator(
      LOCAL_SUBTITLE_WINDOWS_CUDA_PACK_DEFINITION.resourceId,
      signal,
    );
  const localSubtitleOverwriteRuntime =
    await initializeLocalSubtitleOverwriteProductionRuntime({
      environment: localSubtitleResourceEnvironment,
      managedResourceRoot: localSubtitleManagedResourceRoot,
      artifacts: localSubtitleArtifacts,
    });
  // The user is only told where it matters, beside the transcriber's "overwrite" option; this line is for us.
  if (localSubtitleOverwriteRuntime.status !== "ready")
    console.warn(`[local-subtitle] Overwriting is off: ${localSubtitleOverwriteRuntime.reason}`);
  const localSubtitleExporter = new LocalSubtitleExporter(
    localSubtitleArtifacts,
    localSubtitleOverwriteRuntime.status === "ready"
      ? {
          overwriteTransaction: localSubtitleOverwriteRuntime.transactions,
          overwriteRecoveryOwner: localSubtitleOverwriteRuntime.recoveryOwner,
        }
      : {},
  );
  const localSubtitleProductionExecutor = new LocalSubtitleProductionExecutor({
    media: localSubtitleMediaNormalizer,
    supervisor: localSubtitleServerSupervisor,
    inputs: localSubtitleInputAuthorizations,
    outputs: localSubtitleOutputAuthorizations,
    exporter: localSubtitleExporter,
    runtimeEnvironment: localSubtitleResourceEnvironment,
    resolveCudaAccelerator: resolveLocalSubtitleCudaAccelerator,
  });
  const localSubtitleBackendResolver = new LocalSubtitleBackendResolver({
    runtimeEnvironment: localSubtitleResourceEnvironment,
    metalAttestationAvailable:
      localSubtitleBackendAttestor.supportedBackends.includes("metal"),
    cudaAttestationAvailable:
      localSubtitleBackendAttestor.supportedBackends.includes("cuda"),
    resolveCudaAccelerator: resolveLocalSubtitleCudaAccelerator,
  });
  localSubtitleJobManager = new LocalSubtitleJobManager({
    registry: localSubtitleSessionRegistry,
    inputs: localSubtitleInputAuthorizations,
    outputs: localSubtitleOutputAuthorizations,
    leases: localSubtitleCapabilityLeases,
    runtimeVerifier: localSubtitleMediaNormalizer,
    backendResolver: localSubtitleBackendResolver,
    modelResolver: localSubtitleModelManager,
    mediaSelections: localSubtitleMediaNormalizer,
    executor: localSubtitleProductionExecutor,
    artifacts: localSubtitleArtifactHandoffs,
  });
  const localSubtitleOverwriteRecoveryAdmissions =
    new LocalSubtitleOverwriteRecoveryAdmissionCoordinator(
      localSubtitleOverwriteRuntime.lifecycleTarget,
    );
  const localSubtitleSessionLifecycle = new LocalSubtitleSessionLifecycle(
    localSubtitleJobManager,
    localSubtitleModelManager,
    localSubtitleMediaNormalizer,
    localSubtitleServerSupervisor,
    localSubtitleSessionRegistry,
    localSubtitleOverwriteRecoveryAdmissions,
  );
  const localSubtitleMainRuntime = new LocalSubtitleMainRuntime(
    localSubtitleSessionLifecycle,
  );
  localSubtitleServerLifecycle = new LocalSubtitleServerAppLifecycle(
    createSharedResourceApplicationShutdown({
      resources: { fence: () => speechResources.fence(), async shutdown() { await speechResources.shutdown(); detachSpeechResources(); } },
      runtimes: [localSubtitleResourceConsumer, { shutdown: reason => subtitleStudio?.dispose(reason) ?? Promise.resolve() }, { shutdown: () => translationKnowledge?.dispose() ?? Promise.resolve() },
        { shutdown: () => videoTrimmer?.shutdown() ?? Promise.resolve() },
        { shutdown: () => audioEditor?.shutdown() ?? Promise.resolve() },
        { shutdown: () => audioRecorder?.shutdown() ?? Promise.resolve() },
        { shutdown: () => screenRecorder?.shutdown() ?? Promise.resolve() },
        { shutdown: () => realtimeSubtitles?.shutdown() ?? Promise.resolve() },
        { shutdown: reason => mediaConverter?.shutdown(reason) ?? Promise.resolve() }],
      smokeServer: speechResourceSmoke,
    }),
  );
  localSubtitleServerLifecycle.install({
    onBeforeQuit: (listener) => app.on("before-quit", listener),
    quit: () => app.quit(),
  });

  // The sync preload handshake must exist before any renderer starts loading.
  const localSubtitleSessionIpcBridge = new LocalSubtitleSessionIpcBridge(
    localSubtitleSessionRegistry,
    localSubtitleArtifacts,
    localSubtitleModelManager,
  );
  const localSubtitleJobIpcBridge = new LocalSubtitleJobIpcBridge(
    localSubtitleJobManager,
    localSubtitleSessionIpcBridge,
  );
  const localSubtitleModelIpcBridge = new LocalSubtitleModelIpcBridge(
    localSubtitleModelManager,
    localSubtitleSessionIpcBridge,
  );
  const localSubtitleRuntimeIpcBridge = new LocalSubtitleRuntimeIpcBridge({
    environment: localSubtitleResourceEnvironment,
    mediaRuntimeVerifier: localSubtitleMediaNormalizer,
    supportedGpuBackends: localSubtitleBackendAttestor.supportedBackends,
    supportedOutputConflictPolicies:
      localSubtitleOverwriteRuntime.status === "ready"
        ? ["index", "overwrite"]
        : ["index"],
    resolveCudaAccelerator: resolveLocalSubtitleCudaAccelerator,
  });
  const localSubtitleOverwriteRecoveryIpcBridge =
    new LocalSubtitleOverwriteRecoveryIpcBridge(localSubtitleOverwriteRuntime);
  const localSubtitleIpcService = new LocalSubtitleIpcService({
    overwriteRecoveryAdmissions: localSubtitleOverwriteRecoveryAdmissions,
    capabilities: {
      inputs: localSubtitleInputAuthorizations,
      outputs: localSubtitleOutputAuthorizations,
      leases: localSubtitleCapabilityLeases,
      artifacts: localSubtitleArtifacts,
      importTokens: localSubtitleImportTokens,
      handoffs: localSubtitleArtifactHandoffs,
    },
    handlers: {
      public: {
        [LOCAL_SUBTITLE_PUBLIC_INVOKE_CHANNELS.probeMedia]: async (
          request,
          context,
        ) => {
          const { fileToken } = request as { readonly fileToken: string };
          return localSubtitleIpcSuccess(
            await localSubtitleMediaNormalizer.probeDraft({
              owner: context.owner,
              fileToken,
              signal: context.signal,
            }),
          );
        },
        ...localSubtitleSessionIpcBridge.handlers.public,
        ...localSubtitleRuntimeIpcBridge.handlers.public,
        ...localSubtitleModelIpcBridge.handlers.public,
        ...protectLegacyResourceAdmissions({ handlers: localSubtitleJobIpcBridge.handlers.public!,
          resources: localSubtitleModelManager, registry: localSubtitleSessionRegistry }),
        ...localSubtitleOverwriteRecoveryIpcBridge.handlers.public,
      },
      importModel: localSubtitleModelIpcBridge.handlers.importModel,
      overwriteRecovery:
        localSubtitleOverwriteRecoveryIpcBridge.handlers.overwriteRecovery,
      onOwnerReleased: (owner) => {
        localSubtitleSessionIpcBridge.releaseOwner(owner);
        localSubtitleMainRuntime.releaseOwner({
          webContentsId: owner.senderId,
          ownerSessionId: owner.ownerSessionId,
        });
      },
    },
  });
  const subtitleTranslationIpcService = new SubtitleTranslationIpcService({
    directoryCapabilities: subtitleTranslationDirectoryCapabilities,
    localOwnerSessions: localSubtitleIpcService.ownerSessions,
    generatedImports: new GeneratedSubtitleImportCandidateService({
      handoffs: localSubtitleArtifactHandoffs,
      directoryCapabilities: subtitleTranslationDirectoryCapabilities,
    }),
  });
  localSubtitleSessionIpcBridge.attach(localSubtitleIpcService);
  setupLocalSubtitleIPC(localSubtitleIpcService);
  setupTranslationIPC(translationService, subtitleTranslationIpcService);
  setupNativeFileSelectionIPC();
  createWindow();
  setupPowerIPC(win);
  setupConversionIPC();
  setupExtractionIPC();
  setupFsIPC();
  setupNameTranslationIPC();
  setupWebLookupIPC();
  setupAgentSessionsIPC();
  setupExternalAgent({ getWindow: () => win });
  setupModelSetupIPC({ resourceDirectory: () => app.getPath("userData") });
  // The Windows build ships the VC++ redistributable in resources/vc-redist; from source there is none.
  setupSystemSetupIPC({ resourcesPath: app.isPackaged ? process.resourcesPath : undefined });

  app.on("activate", () => {
    showMainWindow();
  });
});

// While the subtitle window is open macOS counts a window as visible, and leaves a minimized or hidden one where it is.
function showMainWindow() {
  const window = BrowserWindow.getAllWindows().find((one) => !isCaptureWindow(one));
  if (!window) {
    void createWindow();
    return;
  }
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  window.focus();
}

// The recorders' hidden windows must not keep the application alive once its last real window is gone.
app.on("browser-window-created", (_event, created) => {
  created.once("closed", () => {
    if (process.platform !== "darwin" && BrowserWindow.getAllWindows().every((window) => isCaptureWindow(window))) app.quit();
  });
});

app.on("window-all-closed", () => {
  win = null;
  if (process.platform !== "darwin") app.quit();
});

app.on("second-instance", () => {
  if (win) {
    // Focus on the main window if the user tried to open another
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

// New window example arg: new windows url
ipcMain.handle("open-win", (_, arg) => {
  const childWindow = new BrowserWindow({
    webPreferences: {
      preload,
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  if (VITE_DEV_SERVER_URL) {
    childWindow.loadURL(`${VITE_DEV_SERVER_URL}#${arg}`);
  } else {
    childWindow.loadFile(indexHtml, { hash: arg });
  }
});

type WindowControlAction = "close" | "minimize" | "toggle-maximize";

ipcMain.handle("window-control", (event, action: WindowControlAction) => {
  const targetWindow = BrowserWindow.fromWebContents(event.sender);
  if (!targetWindow) {
    return { success: false };
  }

  switch (action) {
    case "minimize":
      targetWindow.minimize();
      return { success: true };
    case "toggle-maximize":
      if (targetWindow.isMaximized()) {
        targetWindow.unmaximize();
      } else {
        targetWindow.maximize();
      }
      return { success: true, isMaximized: targetWindow.isMaximized() };
    case "close":
      targetWindow.close();
      return { success: true };
    default:
      return { success: false };
  }
});

ipcMain.on("show-notification", (_event, { title, body }: { title: string; body: string }) => {
  if (Notification.isSupported()) {
    new Notification({ title, body, silent: audioRecorder?.keepsAppSilent() ?? false }).show();
  }
});

ipcMain.handle("show-item-in-folder", (_event, filePath: string) => {
  shell.showItemInFolder(filePath);
});

ipcMain.handle("select-output-directory", async (_event, options?: { title?: string; buttonLabel?: string }) => {
  return await dialog.showOpenDialog({
    title: options?.title ?? "选择输出目录",
    properties: ["openDirectory", "createDirectory"],
    buttonLabel: options?.buttonLabel ?? "选择此目录",
  });
});
