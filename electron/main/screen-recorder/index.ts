import { randomUUID } from 'node:crypto';
import { readFile, statfs } from 'node:fs/promises';
import path from 'node:path';
import { app, dialog, globalShortcut, ipcMain, powerSaveBlocker, screen, shell, systemPreferences, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { recorderUnsupportedReason } from '../../../src/audio-recorder/contract';
import { mediaUrl } from '../../../src/media-editing/media-url';
import { SCREEN_EVENTS, SCREEN_METHODS, screenChannel } from '../../../src/screen-recorder/channels';
import { screenRequestSchemas, type InputDevice, type ScreenErrorCode, type ScreenMethod, type ScreenRequest, type ScreenResult, type ScreenSource, type ScreenStart, type ScreenValues } from '../../../src/screen-recorder/contract';
import { MAC_AUDIO_PRIVACY_URL } from '../audio-recorder/ipc';
import { defaultRecordingDirectory, OutputDirectorySetting } from '../audio-recorder/settings';
import { MediaRuntime } from '../media-converter/engine/runtime';
import { mainWindowTrust } from '../media-converter/ipc';
import { serveMedia } from '../media-editing/stream';
import type { LocalSubtitleResourceEnvironment } from '../subtitle-studio/transcription/native/resource-path';
import { ScreenControls } from './controls';
import { ScreenRecorderError } from './errors';
import { ScreenCaptureHost } from './host';
import { QuickStart } from './quick-start';
import { pickRegion, type RegionOptions } from './region';
import { makePoster, saveRecording } from './save';
import { ScreenRecorderService } from './service';
import { ScreenSources } from './sources';
import { ScreenStore } from './store';

/**
 * Assembles the screen recorder in the main process (docs/features/screen-recorder/design.md): the hidden
 * capture window, the service over `<userData>/screen-recorder`, ffmpeg for saving, and the
 * `screen-recorder:` IPC, which answers only the application's own window. Where the recorder does not run
 * every channel answers `platform_unsupported` and nothing else is built.
 */
export interface RegisterScreenRecorderOptions {
  getWindow: () => BrowserWindow | null;
  environment: LocalSubtitleResourceEnvironment;
  userDataPath: string;
  /** Folder of the preload bundles. */
  preloadDirectory: string;
  /** Loads one of the pages in `public/` into a window. */
  loadPage: (window: BrowserWindow, page: string) => Promise<void>;
  addToConverter: (file: string) => Promise<ScreenValues['openInConverter'] | null>;
}

const MEDIA = 'screen';
const log = (message: string, error?: unknown) => console.warn(`[screen-recorder] ${message}`, error ?? '');

type Handlers = { [K in ScreenMethod]: (request: ScreenRequest<K>) => Promise<ScreenValues[K]> };

export function registerScreenIpc(ipc: Pick<Electron.IpcMain, 'handle'>, handlers: Handlers | null, ready: Promise<unknown>, trust: (event: IpcMainInvokeEvent) => boolean) {
  let open = true;
  const failure = (code: ScreenErrorCode): ScreenResult<never> => ({ ok: false, error: { code } });
  for (const method of SCREEN_METHODS) ipc.handle(screenChannel(method), async (event, input: unknown) => {
    if (!handlers) return failure('platform_unsupported');
    let trusted = false;
    try { trusted = trust(event); } catch { /* not ours */ }
    const parsed = screenRequestSchemas[method].safeParse(input);
    if (!trusted || !parsed.success) return failure('invalid_request');
    await ready;
    if (!open) return failure('busy');
    try { return { ok: true, value: await (handlers[method] as (request: unknown) => Promise<unknown>)(parsed.data) }; }
    catch (error) {
      if (error instanceof ScreenRecorderError) return failure(error.code);
      log(`The request ${method} failed.`, error);
      return failure('unknown');
    }
  });
  return { close: () => { open = false; } };
}

export function registerScreenRecorder(options: RegisterScreenRecorderOptions) {
  const { getWindow } = options;
  const { platform } = process;
  const trust = mainWindowTrust(getWindow);
  if (recorderUnsupportedReason(platform, process.getSystemVersion()) !== null) {
    registerScreenIpc(ipcMain, null, Promise.resolve(), trust);
    return { shutdown: () => Promise.resolve() };
  }
  const mac = platform === 'darwin';
  const synthetic = !app.isPackaged && process.env.FUSIONKIT_TEST_SCREEN_SOURCE === 'synthetic';
  const root = path.join(options.userDataPath, 'screen-recorder');
  const store = new ScreenStore(path.join(root, 'sessions'));
  const settings = new OutputDirectorySetting({ file: path.join(root, 'settings.json'), defaultDirectory: defaultRecordingDirectory(() => app.getPath('videos'), undefined, { folder: mac ? 'Movies' : 'Videos', name: 'FusionKit 录屏' }) });
  const runtime = new MediaRuntime({ environment: options.environment, workingDirectory: path.join(root, 'work'), platform });
  const freeBytes = async (directory: string) => { const info = await statfs(directory); return Number(info.bavail) * Number(info.bsize); };
  const capture = new ScreenCaptureHost({
    preloadPath: path.join(options.preloadDirectory, 'screen-recorder-host.mjs'), loadPage: window => options.loadPage(window, 'screen-recorder-host.html'), synthetic, platform, log,
  });
  const window = () => { const current = getWindow(); return current && !current.isDestroyed() ? current : null; };
  const sources = new ScreenSources({ synthetic, ownWindowId: () => window()?.getMediaSourceId() ?? null });
  const access = () => !mac || synthetic || systemPreferences.getMediaAccessStatus('screen') === 'granted' ? 'granted' as const : 'needed' as const;
  const send = (channel: string, payload: unknown) => { const contents = window()?.webContents; if (contents && !contents.isDestroyed()) contents.send(channel, payload); };
  const controls = new ScreenControls({
    preloadPath: path.join(options.preloadDirectory, 'screen-recorder-region.mjs'), loadPage: options.loadPage, platform, onScreen: !synthetic, log,
    press: action => {
      try {
        const { phase, active } = service.snapshot();
        if (action === 'stop') void service.stop().catch(error => log('The recording could not be ended.', error));
        else if (action === 'mute') service.mute(!active?.microphoneMuted);
        else if (phase === 'paused') service.resume();
        else service.pause();
      } catch (error) { log(`The button ${action} came too late.`, error); }
    },
  });
  const service: ScreenRecorderService = new ScreenRecorderService({
    capture, store, outputDirectory: () => settings.get(), screenAccess: access, freeBytes,
    save: (source, journal, signal) => saveRecording(runtime, source, journal, freeBytes, signal),
    window: {
      minimize: () => { const current = window(); if (!current || current.isMinimized() || !current.isVisible()) return false; current.minimize(); return true; },
      restore: () => { const current = window(); if (current?.isMinimized()) current.restore(); },
    },
    shortcuts: globalShortcut, startKeys: () => quickStart.state(),
    power: { start: () => powerSaveBlocker.start('prevent-display-sleep'), stop: id => { if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id); } },
    newId: randomUUID, now: () => Date.now(), sleep: milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
    emit: snapshot => { controls.follow(snapshot); send(SCREEN_EVENTS.changed, snapshot); },
    emitProgress: progress => { controls.progress(progress); send(SCREEN_EVENTS.progress, progress); }, log,
  });

  const ready = settings.load().then(() => service.initialize()).catch(error => log('The screen recorder could not get ready.', error));
  let microphones: InputDevice[] = [];
  let choosing = false;
  const closing = new AbortController();
  /** Made when the list first shows a recording, one after the other. */
  let postering: Promise<unknown> = Promise.resolve();
  const poster = async (id: string): Promise<string> => {
    const target = store.poster(id);
    const read = async () => 'data:image/jpeg;base64,' + (await readFile(target)).toString('base64');
    try { return await read(); } catch { /* not made yet */ }
    const made = postering.then(async () => {
      closing.signal.throwIfAborted();
      const file = await service.file(id);
      await makePoster(runtime, file, service.snapshot().recordings.find(item => item.id === id)?.durationMs ?? 0, target, closing.signal);
      return read();
    });
    postering = made.catch(() => undefined);
    return made;
  };
  /** Where the controls belong. Some systems do not say which display a source is, and that must not stop a recording. */
  const displayOf = (source: ScreenSource) => {
    if (source.kind === 'screen') { try { return sources.display(source.id); } catch { /* the one the user is at */ } }
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  };
  const requireAccess = () => { if (access() !== 'granted') throw new ScreenRecorderError('screen_denied', 'macOS has not allowed screen recording.'); };

  const chooseRegion = async (sourceId: string, initial: RegionOptions['initial'], texts: RegionOptions['texts']) => {
    requireAccess();
    if (choosing || service.busy) throw new ScreenRecorderError('busy', 'Not now.');
    const display = sources.display(sourceId);
    choosing = true;
    try {
      const picked = await pickRegion({ display, initial, texts, onScreen: !synthetic, preloadPath: path.join(options.preloadDirectory, 'screen-recorder-region.mjs'), loadPage: overlay => options.loadPage(overlay, 'screen-recorder-region.html') });
      if (!picked || closing.signal.aborted) return null;
      const current = sources.display(sourceId);
      if (current.id !== display.id || current.scaleFactor !== display.scaleFactor ||
          current.bounds.x !== display.bounds.x || current.bounds.y !== display.bounds.y ||
          current.bounds.width !== display.bounds.width || current.bounds.height !== display.bounds.height) {
        throw new ScreenRecorderError('source_missing', 'The display changed during selection.');
      }
      return picked;
    } finally { choosing = false; }
  };
  const start = async (request: ScreenStart, minimizedForSelection = false) => {
    requireAccess();
    if (choosing) throw new ScreenRecorderError('busy', 'A region is being chosen.');
    const source = sources.get(request.sourceId);
    const microphone = request.microphoneId === null ? null : microphones.find(device => device.id === request.microphoneId)?.label ?? '';
    if (!service.busy) controls.prepare({ kind: source.kind, region: request.region, texts: request.controls, display: displayOf(source) });
    await service.start(request, { id: source.id, name: source.name }, microphone, minimizedForSelection);
  };
  const quickStart = new QuickStart({
    shortcuts: globalShortcut, busy: () => service.busy || choosing, start, log,
    list: async kind => { requireAccess(); return sources.list(kind, false); },
    atCursor: screens => {
      const { id } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      return screens.find(source => { try { return sources.display(source.id).id === id; } catch { return false; } });
    },
    focused: () => window()?.isFocused() ?? false,
    selectAndStart: async (source, settings, texts) => {
      // Keep the exact same desktop visible from drawing through capture. Never surface a background window.
      const own = window();
      const minimize = settings.minimize && own !== null && own.isFocused();
      // Showing any window after Cmd+H can show the whole application on macOS.
      if (mac && app.isHidden()) own?.hide();
      else if (minimize) own.minimize();
      try {
        const picked = await chooseRegion(source.id, null, { ...texts, confirm: null });
        if (picked?.start) await start({ ...settings, minimize, sourceId: source.id, region: picked.region }, minimize);
      } finally {
        // Once recording, the service takes care of restoration on stop.
        if (minimize && !service.busy && !closing.signal.aborted && !own.isDestroyed() && own.isMinimized()) own.restore();
      }
    },
    refused: code => send(SCREEN_EVENTS.refused, code),
  });

  const handlers: Handlers = {
    getSnapshot: async () => { await service.refresh(); return service.snapshot(); },
    listSources: async ({ kind }) => { requireAccess(); return sources.list(kind); },
    listMicrophones: async () => {
      if (service.busy) throw new ScreenRecorderError('busy', 'A recording is running.');
      return microphones = await capture.listMicrophones();
    },
    pickRegion: async ({ sourceId, initial, ...texts }) => {
      requireAccess();
      if (choosing || service.busy) throw new ScreenRecorderError('busy', 'Not now.');
      const own = window();
      // The user must see what is behind FusionKit to frame it.
      const visible = !!own?.isVisible();
      if (visible) own!.hide();
      try {
        return await chooseRegion(sourceId, initial, texts);
      } finally {
        if (visible && own && !own.isDestroyed()) { own.show(); own.focus(); }
      }
    },
    requestAccess: async () => {
      if (!mac) throw new ScreenRecorderError('platform_unsupported', 'Only macOS asks for this permission.');
      // Asking once puts FusionKit on the system's list, where the user can then allow it.
      if (access() !== 'granted') await sources.list('screen').catch(() => undefined);
      await shell.openExternal(MAC_AUDIO_PRIVACY_URL);
      return {};
    },
    start: async request => { await start(request); return {}; },
    setQuickStart: async plan => { quickStart.set(plan); service.notify(); return {}; },
    pause: async () => { service.pause(); return {}; },
    resume: async () => { service.resume(); return {}; },
    stop: async () => { await service.stop(); return {}; },
    discard: async () => { await service.discard(); return {}; },
    mute: async ({ muted }) => { service.mute(muted); return {}; },
    pickOutputDirectory: async () => {
      const own = window();
      const request = { properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] };
      const { canceled, filePaths } = own ? await dialog.showOpenDialog(own, request) : await dialog.showOpenDialog(request);
      if (canceled || !filePaths[0]) return { changed: false };
      await settings.set(filePaths[0]);
      service.notify();
      return { changed: true };
    },
    resetOutputDirectory: async () => { await settings.reset(); service.notify(); return {}; },
    recover: async ({ id }) => { await service.recover(id); return {}; },
    remove: async ({ id }) => { await service.remove(id); return {}; },
    trash: async ({ id }) => { await service.trash(id, file => shell.trashItem(file)); return {}; },
    reveal: async ({ id }) => { shell.showItemInFolder(await service.file(id)); return {}; },
    open: async ({ id }) => {
      const issue = await shell.openPath(await service.file(id));
      if (issue) throw new Error(issue);
      return {};
    },
    listen: async ({ id }) => { await service.file(id); return { url: mediaUrl(MEDIA, id) }; },
    source: async ({ id }) => ({ path: await service.file(id) }),
    openInConverter: async ({ id }) => {
      const added = await options.addToConverter(await service.file(id));
      if (!added) throw new ScreenRecorderError('busy', 'The converter cannot take the file now.');
      return added;
    },
    // A list without pictures still works.
    poster: async ({ id }) => ({ image: await poster(id).catch(error => { log('No picture for a recording.', error); return ''; }) }),
    rename: async ({ id, name }) => ({ fileName: await service.rename(id, name) }),
    clearFinished: async () => ({ removed: await service.clearFinished() }),
  };
  const registration = registerScreenIpc(ipcMain, handlers, ready, trust);
  const unserve = serveMedia(MEDIA, id => service.file(id));
  let stopping: Promise<void> | undefined;
  return {
    shutdown: () => stopping ??= (async () => {
      registration.close();
      closing.abort();
      quickStart.dispose();
      unserve();
      await ready;
      await service.shutdown().catch(error => log('The screen recorder did not shut down cleanly.', error));
      controls.close();
      await postering;
    })(),
  };
}
