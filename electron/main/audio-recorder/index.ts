import { randomUUID } from 'node:crypto';
import { statfs } from 'node:fs/promises';
import path from 'node:path';
import { app, dialog, ipcMain, powerSaveBlocker, shell, type BrowserWindow, type Dialog, type IpcMainInvokeEvent, type Shell } from 'electron';
import type { ApplicationShutdownReason } from '../app-shutdown';
import { mainWindowTrust } from '../media-converter/ipc';
import { MediaRuntime } from '../media-converter/engine/runtime';
import type { LocalSubtitleResourceEnvironment } from '../subtitle-studio/transcription/native/resource-path';
import { RecordingFinalizer, type FfmpegRunner } from './finalize';
import { HostFrameSource, isCaptureWindow } from './host';
import { createRecorderHandlers, recorderEventSenders, registerRecorderIpc, type RecorderIpc } from './ipc';
import { RecorderService } from './service';
import { OutputDirectorySetting } from './settings';
import type { PcmFrameSource } from './source';
import { SessionStore } from './store';

/**
 * Assembles the audio recorder in the main process (docs/features/audio-recorder/design.md §6): the
 * hidden capture window as the audio source, the session service over `<userData>/audio-recorder`,
 * the bundled ffmpeg for encoding, and the `audio-recorder:` IPC. Registration reads nothing heavy;
 * the startup scan (earlier recordings that were cut off) is awaited by every request. Outside
 * Windows every channel answers `platform_unsupported` and nothing else is built.
 */

export interface RegisterAudioRecorderOptions {
  getWindow: () => BrowserWindow | null;
  /** Where the verified transcription runtime is; its ffmpeg encodes the recordings. */
  environment: LocalSubtitleResourceEnvironment;
  userDataPath: string;
  platform: NodeJS.Platform | string;
  /** Absolute path of the capture window's preload bundle. */
  hostPreloadPath: string;
  /** Loads the capture page into its window. */
  loadHostPage: (window: BrowserWindow) => Promise<void>;
  /** Adds a published recording to the media converter; false when it cannot take it. */
  addToConverter: (filePath: string) => Promise<boolean>;
  ipc?: RecorderIpc;
  dialog?: Pick<Dialog, 'showOpenDialog'>;
  shell?: Pick<Shell, 'showItemInFolder'>;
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
  shutdown(reason?: ApplicationShutdownReason): Promise<void>;
}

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

  if (platform !== 'win32') {
    const registration = registerRecorderIpc({ ipc, handlers: null, trust, log });
    return { ready: Promise.resolve(), shutdown: () => { registration.close(); return Promise.resolve(); } };
  }

  const root = path.join(options.userDataPath, 'audio-recorder');
  const store = new SessionStore(path.join(root, 'sessions'));
  const settings = new OutputDirectorySetting({ file: path.join(root, 'settings.json'), defaultDirectory: path.join(app.getPath('music'), 'FusionKit 录音') });
  const runtime = options.finalizerRuntime ?? new MediaRuntime({ environment: options.environment, workingDirectory: path.join(root, 'work'), platform });
  const source = options.source ?? new HostFrameSource({
    preloadPath: options.hostPreloadPath, loadPage: options.loadHostPage, log,
    synthetic: options.synthetic ?? resolveSyntheticSource(process.env, app.isPackaged),
  });
  const senders = recorderEventSenders(getWindow);
  const service = new RecorderService({
    source, store, finalizer: new RecordingFinalizer(runtime), outputDirectory: () => settings.get(),
    power: { start: () => powerSaveBlocker.start('prevent-app-suspension'), stop: id => { if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id); } },
    now: () => performance.now(), epoch: () => Date.now(),
    freeDiskBytes: async directory => { const info = await statfs(directory); return Number(info.bavail) * Number(info.bsize); },
    newId: () => randomUUID(), sleep: milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
    emit: senders.changed, emitLevel: senders.level, log,
  });

  const ready = settings.load().then(() => service.initialize()).then(() => undefined, error => log('The audio recorder could not get ready.', error));
  const handlers = createRecorderHandlers({
    service, settings, dialog: options.dialog ?? dialog, getWindow, shell: options.shell ?? shell, addToConverter: options.addToConverter, log,
  });
  const registration = registerRecorderIpc({ ipc, handlers, ready, trust, log });

  let stopping: Promise<void> | undefined;
  const shutdown = () => stopping ??= (async () => {
    registration.close();
    try { await service.shutdown(); }
    catch (error) { log('The audio recorder did not shut down cleanly.', error); }
    finally { await source.stop().catch(() => undefined); }
  })();
  return { ready, shutdown };
}
