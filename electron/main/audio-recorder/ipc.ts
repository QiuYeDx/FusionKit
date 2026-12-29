import path from 'node:path';
import { lstat } from 'node:fs/promises';
import type { BrowserWindow, Dialog, IpcMain, IpcMainInvokeEvent, Shell } from 'electron';
import type { z } from 'zod';
import { RECORDER_CHANNELS } from '../../../src/audio-recorder/channels';
import {
  recorderErrorCodeSchema, recorderRequestSchemas,
  type Role, type LevelEvent, type PreferencesRequest, type RecorderErrorCode, type RecorderMethod, type RecorderResult, type RecorderSnapshot, type RecorderValues,
} from '../../../src/audio-recorder/contract';
import { FinalizeError } from './finalize';
import { RecorderError, type RecorderService } from './service';
import type { JsonSetting, OutputDirectorySetting } from './settings';
import type { RecorderShortcuts } from './shortcuts';

/**
 * The `audio-recorder:` IPC of the main process (design §7.2). Every channel answers only the main
 * frame of the application window (`trust`); anything else, and any request that fails its strict
 * schema, is `invalid_request` and reaches no handler. Where the recorder does not run every channel
 * stays registered and answers `platform_unsupported`. No request carries a path: the output folder
 * comes from the dialog here and a recording is named by its id.
 */

export type RecorderHandlers = { [K in RecorderMethod]: (request: z.infer<(typeof recorderRequestSchemas)[K]>) => Promise<RecorderValues[K]> };
export type RecorderIpc = Pick<IpcMain, 'handle' | 'removeHandler'>;
export const RECORDER_METHODS = Object.freeze(Object.keys(recorderRequestSchemas) as RecorderMethod[]);

const defaultLog = (message: string, error?: unknown) => console.warn(`[audio-recorder] ${message}`, error ?? '');
const failure = (code: RecorderErrorCode): { ok: false; error: { code: RecorderErrorCode } } => ({ ok: false, error: { code } });

/** The code a renderer sees: anything unexpected is logged here and answered `unknown`. */
export function toRecorderErrorCode(error: unknown, log: (message: string, error?: unknown) => void = defaultLog): RecorderErrorCode {
  if (error instanceof RecorderError || error instanceof FinalizeError) {
    const code = recorderErrorCodeSchema.safeParse(error.code);
    if (code.success) return code.data;
  }
  log('An audio recorder request failed.', error);
  return 'unknown';
}

export interface RecorderIpcOptions {
  ipc: RecorderIpc;
  /** Null where the recorder does not run. */
  handlers: RecorderHandlers | null;
  /** Every request waits for it (the startup scan); it never rejects. */
  ready?: Promise<unknown>;
  trust: (event: IpcMainInvokeEvent) => boolean;
  log?: (message: string, error?: unknown) => void;
}

export interface RecorderIpcRegistration {
  /** From now on every request answers `busy`; the channels stay registered. */
  close(): void;
  dispose(): void;
}

export function registerRecorderIpc(options: RecorderIpcOptions): RecorderIpcRegistration {
  const { ipc, handlers, trust } = options;
  const ready = options.ready ?? Promise.resolve();
  const log = options.log ?? defaultLog;
  let open = true;

  const invoke = async <K extends RecorderMethod>(method: K, event: IpcMainInvokeEvent, input: unknown): Promise<RecorderResult<RecorderValues[K]>> => {
    if (!handlers) return failure('platform_unsupported');
    if (!open) return failure('busy');
    let trusted = false;
    try { trusted = trust(event); } catch { trusted = false; }
    if (!trusted) return failure('invalid_request');
    const schema: z.ZodType = recorderRequestSchemas[method];
    const parsed = schema.safeParse(input);
    if (!parsed.success) return failure('invalid_request');
    try { await ready; } catch { return failure('busy'); }
    if (!open) return failure('busy');
    try {
      return { ok: true, value: await (handlers[method] as (request: unknown) => Promise<RecorderValues[K]>)(parsed.data) };
    } catch (error) {
      return failure(toRecorderErrorCode(error, log));
    }
  };

  for (const method of RECORDER_METHODS) ipc.handle(RECORDER_CHANNELS[method], (event, input: unknown) => invoke(method, event, input));
  return {
    close: () => { open = false; },
    dispose: () => {
      open = false;
      for (const method of RECORDER_METHODS) ipc.removeHandler(RECORDER_CHANNELS[method]);
    },
  };
}

/** Sends the recorder's events to the application window while it is alive. */
export function recorderEventSenders(getWindow: () => BrowserWindow | null) {
  const send = (channel: string, payload: unknown) => {
    const window = getWindow();
    if (!window || window.isDestroyed()) return;
    const contents = window.webContents;
    if (contents && !contents.isDestroyed()) contents.send(channel, payload);
  };
  return {
    changed: (snapshot: RecorderSnapshot) => send(RECORDER_CHANNELS.changed, snapshot),
    level: (level: LevelEvent) => send(RECORDER_CHANNELS.level, level),
  };
}

export interface RecorderHandlerDependencies {
  /** Default: no system settings to open (Windows has no such permission). */
  platform?: NodeJS.Platform | string;
  service: RecorderService;
  settings: OutputDirectorySetting;
  shortcuts: RecorderShortcuts;
  /** What a recording started by a shortcut uses; the page keeps it current. */
  preferences: JsonSetting<PreferencesRequest>;
  dialog: Pick<Dialog, 'showOpenDialog'>;
  getWindow: () => BrowserWindow | null;
  shell: Pick<Shell, 'showItemInFolder' | 'trashItem' | 'openPath' | 'openExternal'>;
  /** Adds a recording to the media converter's queue; false when the converter cannot take it. */
  addToConverter: (filePath: string) => Promise<RecorderValues['openInConverter'] | null>;
  /** The address at which the page may play a recording. */
  mediaUrl?: (id: string) => string;
  log?: (message: string, error?: unknown) => void;
}

/** System Settings → Privacy & Security, at the list that holds the system audio permission. */
export const MAC_AUDIO_PRIVACY_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';

export function createRecorderHandlers(dependencies: RecorderHandlerDependencies): RecorderHandlers {
  const { service, settings, shortcuts, preferences, dialog, getWindow, shell, addToConverter } = dependencies;

  /** The published file of an id, which must still be a regular file. */
  const existingFile = async (id: string, role?: Role): Promise<string> => {
    const filePath = service.publishedPath(id, role);
    if (filePath && role && !(await lstat(path.dirname(filePath)).catch(() => null))?.isDirectory()) throw new RecorderError('not_found', 'Missing tracks.');
    if (!filePath) throw new RecorderError('not_found', 'Only a recording this tool published can be used.');
    const stats = await lstat(filePath).catch(() => null);
    if (!stats?.isFile() || stats.isSymbolicLink()) throw new RecorderError('not_found', 'The recording is no longer there.');
    return filePath;
  };

  return {
    listInputs: () => service.listInputs(),
    storageBudget: () => service.storageBudget(),
    editMarks: async ({ id, marks, labels, expected, expectedLabels }) => { await service.editMarks(id, marks, labels, expected, expectedLabels); return {}; },
    testInput: async ({ inputId, mix, excludeOwnAudio }) => {
      // A renderer crash bypasses React cleanup.
      const owner = getWindow()?.webContents;
      const release = () => { void service.stopInputTest(); };
      const cleanup = () => {
        owner?.removeListener('render-process-gone', release);
        owner?.removeListener('destroyed', release);
      };
      owner?.once('render-process-gone', release);
      owner?.once('destroyed', release);
      try { await service.testInput(inputId, cleanup, mix, excludeOwnAudio); }
      catch (error) { cleanup(); throw error; }
      return {};
    },
    stopInputTest: async () => { await service.stopInputTest(); return {}; },
    getSnapshot: async () => { await service.refreshAvailability(); return service.snapshot(); },
    start: async request => {
      // Once running, capture continues in the background. A pending user request belongs to its page.
      const owner = getWindow()?.webContents;
      const cancel = () => { void service.cancelStart(); };
      owner?.once('destroyed', cancel);
      owner?.once('render-process-gone', cancel);
      try { await service.start(request); return {}; }
      finally {
        owner?.removeListener('destroyed', cancel);
        owner?.removeListener('render-process-gone', cancel);
      }
    },
    pause: async () => { service.pause(); return {}; },
    resume: async () => { service.resume(); return {}; },
    mark: async () => ({ marked: service.mark() }),
    stop: async ({ startingOnly }) => { await (startingOnly ? service.cancelStart() : service.stop()); return {}; },
    discardActive: async () => { await service.discardActive(); return {}; },
    pickOutputDirectory: async () => {
      const window = getWindow();
      const options = { properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] };
      const selection = window && !window.isDestroyed() ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      const directory = selection.canceled ? undefined : selection.filePaths[0];
      if (!directory) return { changed: false };
      await settings.set(directory);
      service.notify();
      return { changed: true };
    },
    resetOutputDirectory: async () => { await settings.reset(); service.notify(); return {}; },
    recover: async ({ id, keepTracks }) => { service.recover(id, keepTracks); return {}; },
    remove: async ({ id }) => { await service.remove(id); return {}; },
    reveal: async ({ id, role }) => { shell.showItemInFolder(await existingFile(id, role)); return {}; },
    open: async ({ id }) => {
      const file = await existingFile(id);
      if (service.capturing) throw new RecorderError('busy', 'Capture in progress.');
      const problem = await shell.openPath(file);
      if (problem) throw new RecorderError('unknown', problem);
      return {};
    },
    listen: async ({ id }) => {
      await existingFile(id);
      if (service.capturing) throw new RecorderError('busy', 'Capture in progress.');
      if (!dependencies.mediaUrl) throw new RecorderError('platform_unsupported', 'No player.');
      return { url: dependencies.mediaUrl(id) };
    },
    rename: async ({ id, name }) => { await existingFile(id); return { fileName: await service.rename(id, name) }; },
    transcriptionSource: async ({ id, role }) => ({ path: await service.transcriptionFile(id, role) }),
    openPrivacySettings: async () => {
      if (dependencies.platform !== 'darwin') throw new RecorderError('platform_unsupported', 'Only macOS asks for this permission.');
      await shell.openExternal(MAC_AUDIO_PRIVACY_URL);
      return {};
    },
    openInConverter: async ({ id }) => {
      const result = await addToConverter(await existingFile(id));
      if (!result) throw new RecorderError('busy', 'The converter cannot take the recording now.');
      return result;
    },
    trashRecording: async ({ id, tracks }) => {
      await service.trashRecording(id, tracks ?? [], file => shell.trashItem(file));
      return {};
    },
    clearFinished: async () => ({ removed: await service.clearFinished() }),
    setShortcutsEnabled: async ({ enabled }) => { await shortcuts.setEnabled(enabled); return {}; },
    setShortcut: async ({ action, accelerator }) => { await shortcuts.setBinding(action, accelerator); return {}; },
    resetShortcuts: async () => { await shortcuts.reset(); return {}; },
    holdShortcuts: async ({ hold }) => { shortcuts.hold(hold); return {}; },
    syncPreferences: async request => {
      if (JSON.stringify(preferences.get()) !== JSON.stringify(request)) await preferences.set(request);
      return {};
    },
  };
}
