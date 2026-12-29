import { randomUUID } from 'node:crypto';
import { lstat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { app, dialog, globalShortcut, ipcMain, Notification, powerSaveBlocker, shell, type BrowserWindow, type Dialog, type IpcMainInvokeEvent, type Shell } from 'electron';
import { recorderUnsupportedReason, recordingFormatsFor, type RecorderValues } from '../../../src/audio-recorder/contract';
import type { ApplicationShutdownReason } from '../app-shutdown';
import { mainWindowTrust } from '../media-converter/ipc';
import { serveMedia } from '../media-editing/stream';
import { mediaUrl } from '../../../src/media-editing/media-url';
import { MediaRuntime } from '../media-converter/engine/runtime';
import type { LocalSubtitleResourceEnvironment } from '../subtitle-studio/transcription/native/resource-path';
import { AppMute } from './app-mute';
import { RecorderCommands } from './commands';
import { RecordingFinalizer, type FfmpegRunner } from './finalize';
import { encodeWithAfconvert } from './mac-encoder';
import { HostFrameSource, isCaptureWindow } from './host';
import { createRecorderHandlers, recorderEventSenders, registerRecorderIpc, type RecorderIpc } from './ipc';
import { RecorderService } from './service';
import { createPreferenceSettings, createShortcutSettings, defaultRecordingDirectory, OutputDirectorySetting } from './settings';
import { RecorderShortcuts, type GlobalShortcutLike } from './shortcuts';
import type { PcmFrameSource } from './source';
import { SessionStore } from './store';

/**
 * Assembles the audio recorder in the main process (docs/features/audio-recorder/design.md §6): the
 * hidden capture window as the audio source, the session service over `<userData>/audio-recorder`,
 * the bundled ffmpeg for encoding, and the `audio-recorder:` IPC. Registration reads nothing heavy;
 * the startup scan (earlier recordings that were cut off) is awaited by every request. Outside
 * Windows and macOS 14.2+ every channel answers `platform_unsupported` and nothing else is built.
 */

export interface RegisterAudioRecorderOptions {
  getWindow: () => BrowserWindow | null;
  /** Where the verified transcription runtime is; its ffmpeg encodes the recordings. */
  environment: LocalSubtitleResourceEnvironment;
  userDataPath: string;
  platform: NodeJS.Platform | string;
  /** macOS's own version; default `process.getSystemVersion()`. */
  systemVersion?: string;
  /** Absolute path of the capture window's preload bundle. */
  hostPreloadPath: string;
  /** Loads the capture page into its window. */
  loadHostPage: (window: BrowserWindow) => Promise<void>;
  /** Adds a published recording to the media converter; false when it cannot take it. */
  addToConverter: (filePath: string) => Promise<RecorderValues['openInConverter'] | null>;
  ipc?: RecorderIpc;
  dialog?: Pick<Dialog, 'showOpenDialog'>;
  shell?: Pick<Shell, 'showItemInFolder' | 'trashItem' | 'openPath' | 'openExternal'>;
  /** Default: Electron's globalShortcut. */
  globalShortcut?: GlobalShortcutLike;
  /** Shows a short message to the user; default: a silent system notification (a sound would be recorded). */
  notify?: (message: string) => void;
  /** Default: `FUSIONKIT_TEST_RECORDER_SOURCE=synthetic` in an unpackaged build, nothing otherwise. */
  synthetic?: boolean;
  /** For tests: replaces the capture window as the audio source. */
  source?: PcmFrameSource;
  finalizerRuntime?: FfmpegRunner;
  trust?: (event: IpcMainInvokeEvent) => boolean;
  log?: (message: string, error?: unknown) => void;
}

export { isCaptureWindow };

export interface AudioRecorderRegistration {
  /** The startup scan; it never rejects. */
  readonly ready: Promise<void>;
  /** Internal handoff for the audio editor, never a renderer-supplied path. */
  publishedMix?(id: string): import('../../../src/audio-recorder/contract').Mix | undefined;
  publishedPath?(id: string): string | null;
  capturing?(): boolean;
  /** A recording runs that leaves FusionKit out: its notifications must make no sound (the system plays those, not a window). */
  keepsAppSilent(): boolean;
  shutdown(reason?: ApplicationShutdownReason): Promise<void>;
}

/** The recorder's part of the page's media addresses. */
const MEDIA = 'recording';
const defaultLog = (message: string, error?: unknown) => console.warn(`[audio-recorder] ${message}`, error ?? '');

/** Test builds only: a tone instead of the system sound. Never in a packaged app. */
export function resolveSyntheticSource(env: Readonly<Record<string, string | undefined>>, packaged: boolean): boolean {
  return !packaged && env.FUSIONKIT_TEST_RECORDER_SOURCE === 'synthetic';
}

export function registerAudioRecorder(options: RegisterAudioRecorderOptions): AudioRecorderRegistration {
  const { getWindow, platform } = options;
  const ipc = options.ipc ?? ipcMain;
  const trust = options.trust ?? mainWindowTrust(getWindow);
  const log = options.log ?? defaultLog;

  if (recorderUnsupportedReason(platform, options.systemVersion ?? process.getSystemVersion()) !== null) {
    const registration = registerRecorderIpc({ ipc, handlers: null, trust, log });
    return { ready: Promise.resolve(), keepsAppSilent: () => false, shutdown: () => { registration.close(); return Promise.resolve(); } };
  }

  const root = path.join(options.userDataPath, 'audio-recorder');
  const store = new SessionStore(path.join(root, 'sessions'));
  const settings = new OutputDirectorySetting({
    file: path.join(root, 'settings.json'),
    defaultDirectory: defaultRecordingDirectory(() => app.getPath('music')),
  });
  const shortcutSettings = createShortcutSettings(path.join(root, 'shortcuts.json'));
  const preferences = createPreferenceSettings(path.join(root, 'preferences.json'), platform);
  let commands: RecorderCommands | undefined;
  const shortcuts = new RecorderShortcuts({
    settings: shortcutSettings, globalShortcut: options.globalShortcut ?? globalShortcut, log,
    run: action => commands?.run(action), onChange: () => service?.notify(),
  });
  const runtime = options.finalizerRuntime ?? new MediaRuntime({ environment: options.environment, workingDirectory: path.join(root, 'work'), platform });
  const source = options.source ?? new HostFrameSource({
    preloadPath: options.hostPreloadPath, loadPage: options.loadHostPage, platform, log,
    synthetic: options.synthetic ?? resolveSyntheticSource(process.env, app.isPackaged),
  });
  const appMute = platform === 'darwin' ? new AppMute() : undefined;
  const senders = recorderEventSenders(getWindow);
  const service: RecorderService = new RecorderService({
    shortcuts: () => shortcuts.state(),
    muteApp: appMute && (muted => appMute.set(muted)),
    source, store, finalizer: new RecordingFinalizer(runtime, platform === 'darwin' ? encodeWithAfconvert : null), formats: recordingFormatsFor(platform), outputDirectory: () => settings.get(),
    power: { start: () => powerSaveBlocker.start('prevent-app-suspension'), stop: id => { if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id); } },
    now: () => performance.now(), epoch: () => Date.now(),
    freeDiskBytes: async directory => { const info = await statfs(directory); return Number(info.bavail) * Number(info.bsize); },
    newId: () => randomUUID(), sleep: milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
    emit: senders.changed, emitLevel: senders.level, log,
  });

  commands = new RecorderCommands({
    service, preferences: () => preferences.get(), now: () => performance.now(), log,
    notify: options.notify ?? (message => { if (Notification.isSupported()) new Notification({ title: 'FusionKit', body: message, silent: true }).show(); }),
  });
  const ready = Promise.all([settings.load(), shortcutSettings.load(), preferences.load()])
    .then(() => service.initialize())
    .then(() => shortcuts.initialize())
    .then(() => undefined, error => log('The audio recorder could not get ready.', error));
  const handlers = createRecorderHandlers({
    platform, service, settings, shortcuts, preferences, dialog: options.dialog ?? dialog, getWindow, shell: options.shell ?? shell, addToConverter: options.addToConverter, log,
    mediaUrl: id => mediaUrl(MEDIA, id),
  });
  const registration = registerRecorderIpc({ ipc, handlers, ready, trust, log });

  const unserve = serveMedia(MEDIA, async id => {
    const file = service.publishedPath(id);
    // Not through a link: the page may only read what the recorder wrote.
    if (!file || !(await lstat(file)).isFile() || service.capturing) throw new Error('No such recording');
    return file;
  });
  let stopping: Promise<void> | undefined;
  const shutdown = () => stopping ??= (async () => {
    registration.close();
    shortcuts.dispose();
    unserve();
    try { await service.shutdown(); }
    catch (error) { log('The audio recorder did not shut down cleanly.', error); }
    finally { appMute?.dispose(); await source.stop().catch(() => undefined); }
  })();
  return { ready, publishedMix: id => service.publishedMix(id), publishedPath: id => service.publishedPath(id), capturing: () => service.capturing,
    keepsAppSilent: () => service.keepsAppSilent, shutdown };
}
