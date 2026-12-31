import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { app, dialog, globalShortcut, ipcMain, powerMonitor, powerSaveBlocker, safeStorage, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { recorderUnsupportedReason } from '../../../src/audio-recorder/contract';
import { REALTIME_EVENTS, REALTIME_METHODS, realtimeChannel } from '../../../src/realtime-subtitles/channels';
import { realtimeRequestSchemas, type OverlayTexts, type RealtimeErrorCode, type RealtimeMethod, type RealtimeResult, type RealtimeStatus, type RealtimeValues, type SentenceSilence } from '../../../src/realtime-subtitles/contract';
import { unitsOf, type CueUnit } from '../../../src/realtime-subtitles/cues';
import { exportName, exportSubtitles, type ExportFormat } from '../../../src/realtime-subtitles/export';
import type { z } from 'zod';
import { documentOf, restoredUnits, toLines } from '../../../src/realtime-subtitles/transcript';
import { TranscriptNotes } from './notes';
import { SessionRecords, TranscriptStore } from './records';
import { renderDocument } from './documents';
import { HostFrameSource } from '../audio-recorder/host';
import { MAC_AUDIO_PRIVACY_URL } from '../audio-recorder/ipc';
import { mainWindowTrust } from '../media-converter/ipc';
import { DashScopeSpeechTask, serviceUrls, SpeechError } from './asr';
import { ConnectionStore, type KeyBox } from './credentials';
import { RealtimeError } from './errors';
import { CaptionShortcuts } from './shortcuts';
import { SubtitleOverlay } from './overlay';
import { RealtimeService } from './service';
import { QwenMtTranslator, TranslationError } from './translate';

/**
 * Assembles realtime subtitles in the main process (docs/features/realtime-subtitles/design.md): a capture page of
 * its own, the session, the subtitle window, the saved key, and the `realtime-subtitles:` IPC, which answers only
 * the application's own window. Where the system sound cannot be captured every channel answers `platform_unsupported`.
 */
export interface RegisterRealtimeSubtitlesOptions {
  getWindow: () => BrowserWindow | null;
  /** Brings the application's window to the front, from the Dock or the taskbar too, or makes it again. */
  openWindow: () => void;
  userDataPath: string;
  /** Folder of the preload bundles. */
  preloadDirectory: string;
  /** Loads one of the pages in `public/` into a window. */
  loadPage: (window: BrowserWindow, page: string) => Promise<void>;
}

const log = (message: string, error?: unknown) => console.warn(`[realtime-subtitles] ${message}`, error instanceof Error ? error.message : error ?? '');

/** Sentences to look at while the window is set up: two of them, in turn. */
export function sampleUnits(texts: OverlayTexts, count: number): CueUnit[] {
  const pairs = [[texts.sampleSource1, texts.sampleTarget1], [texts.sampleSource2, texts.sampleTarget2]];
  return Array.from({ length: count }, (_, index) => {
    const [source, text] = pairs[(count - 1 - index) % 2], id = `sample-${count - index}`;
    return { id, members: [id], speaker: { id: (count - 1 - index) % 2 + 1 }, beginMs: 0, endMs: 1, source, status: 'final', translation: { state: 'done', text, language: '', error: null } };
  });
}

type Parsed<K extends RealtimeMethod> = z.output<(typeof realtimeRequestSchemas)[K]>;
export type RealtimeHandlers = { [K in RealtimeMethod]: (request: Parsed<K>) => Promise<RealtimeValues[K]> };

export function registerRealtimeIpc(ipc: Pick<Electron.IpcMain, 'handle'>, handlers: RealtimeHandlers | null, ready: Promise<unknown>, trust: (event: IpcMainInvokeEvent) => boolean) {
  let open = true;
  const failure = (code: RealtimeErrorCode): RealtimeResult<never> => ({ ok: false, error: { code } });
  for (const method of REALTIME_METHODS) ipc.handle(realtimeChannel(method), async (event, input: unknown) => {
    if (!handlers) return failure('platform_unsupported');
    let trusted = false;
    try { trusted = trust(event); } catch { /* not ours */ }
    const parsed = realtimeRequestSchemas[method].safeParse(input);
    if (!trusted || !parsed.success) return failure('invalid_request');
    await ready;
    if (!open) return failure('busy');
    try { return { ok: true, value: await (handlers[method] as (request: unknown) => Promise<unknown>)(parsed.data) }; }
    catch (error) {
      if (error instanceof RealtimeError) return failure(error.code);
      log(`The request ${method} failed.`, error);
      return failure('unknown');
    }
  });
  return { close: () => { open = false; } };
}

/** Test builds only: a local server in place of the services, and a tone in place of the system sound. */
export function testServer(env: Readonly<Record<string, string | undefined>>, packaged: boolean): string | null {
  const value = env.FUSIONKIT_TEST_REALTIME;
  return !packaged && value && /^127\.0\.0\.1:\d+$/.test(value) ? value : null;
}

export function registerRealtimeSubtitles(options: RegisterRealtimeSubtitlesOptions) {
  const { platform } = process;
  /** On macOS the application, and with it a session, outlives its window; what is left then answers nothing any more. */
  const getWindow = () => { const window = options.getWindow(); return window && !window.isDestroyed() ? window : null; };
  const trust = mainWindowTrust(getWindow);
  if (recorderUnsupportedReason(platform, process.getSystemVersion()) !== null) {
    registerRealtimeIpc(ipcMain, null, Promise.resolve(), trust);
    return { shutdown: () => Promise.resolve() };
  }
  const test = testServer(process.env, app.isPackaged);
  const root = path.join(options.userDataPath, 'realtime-subtitles');
  // The tests' keys are made up, and asking for the keychain would stop them.
  const box: KeyBox = test ? { available: () => true, encrypt: text => Buffer.from(text).reverse(), decrypt: data => Buffer.from(data).reverse().toString() }
    : { available: () => safeStorage.isEncryptionAvailable(), encrypt: text => safeStorage.encryptString(text), decrypt: data => safeStorage.decryptString(data) };
  const connections = new ConnectionStore(path.join(root, 'connection.json'), box, log);
  const urls: typeof serviceUrls = test ? () => ({ speech: `ws://${test}/speech`, translation: `http://${test}/translation` }) : serviceUrls;

  const send = (channel: string, payload: unknown) => { const contents = getWindow()?.webContents; if (contents && !contents.isDestroyed()) contents.send(channel, payload); };
  let texts: OverlayTexts | null = null;
  /** The window shows samples: there is no session, nothing is heard and nothing is sent. */
  let preview = false;
  const keys = new CaptionShortcuts(path.join(root, 'shortcuts.json'), globalShortcut, async action => {
    const status = service.status();
    if (action === 'start' || action === 'export') {
      // The renderer owns input choice, consent, and model preferences. Never cache a
      // replayable start request (including a microphone acknowledgement) in a hotkey.
      const current = getWindow();
      if (!current || current.webContents.isLoadingMainFrame()) { options.openWindow(); return; }
      if (action === 'start' && status.phase === 'idle') send(REALTIME_EVENTS.shortcut, { kind: 'start' });
      if (action === 'export' && status.session) send(REALTIME_EVENTS.shortcut, { kind: 'export', sessionId: status.session.id });
    } else if (action === 'stop') {
      await service.stop();
      await records.flush();
    } else if (action === 'pause') {
      if (status.phase === 'paused' && status.session) await service.resume(status.session.limits);
      else await service.pause();
    } else if (action === 'save') {
      await records.save(service.snapshot());
      send(REALTIME_EVENTS.shortcut, { kind: 'saved' });
    } else if (action === 'lock') {
      overlay.setStyle({ visible: true, locked: !overlay.style.locked });
    } else if (action === 'visible') {
      if (preview && closePreview()) return;
      overlay.setStyle({ visible: !overlay.style.visible });
      if (!overlay.style.visible && !getWindow()) options.openWindow();
    }
  }, () => service.notify(), error => {
    const code = error instanceof RealtimeError ? error.code : 'unknown';
    if (code === 'budget_reached' || code === 'duration_reached' || !getWindow()) options.openWindow();
    send(REALTIME_EVENTS.shortcut, { kind: 'error', code });
  });
  const overlay = new SubtitleOverlay({
    file: path.join(root, 'overlay.json'), preloadPath: path.join(options.preloadDirectory, 'realtime-subtitles-overlay.mjs'),
    loadPage: window => options.loadPage(window, 'realtime-subtitles-overlay.html'), platform, onScreen: !test || process.env.FUSIONKIT_TEST_WINDOW !== 'quiet', log,
    loadPanel: window => options.loadPage(window, 'realtime-subtitles-panel.html'),
    onStyle: () => service.notify(),
    onDisplay: display => { try { service.setDisplay(display); } catch (error) { log('What is shown could not be changed.', error); service.notify(); } },
    onHidden: () => {
      if (closePreview()) return;
      overlay.setStyle({ visible: false });
      // Something has to show that a session runs.
      if (!getWindow()) options.openWindow();
    },
    hideOthers: () => getWindow()?.hide(),
    press: action => {
      if (action === 'open') { options.openWindow(); return; }
      const { phase } = service.status();
      const work = action === 'stop' ? service.stop() : phase === 'paused' ? service.resume(service.status().session!.limits) : service.pause();
      work.catch(error => {
        // The limits are raised in the application's own window, which also says so.
        if (error instanceof RealtimeError && ['budget_reached', 'duration_reached'].includes(error.code)) options.openWindow();
        else log(`The button ${action} came too late.`, error);
      });
    },
  });

  const closePreview = () => { if (!preview) return false; preview = false; service.notify(); return true; };
  /** The window and its shortcut follow the session. */
  const follow = (status: RealtimeStatus) => {
    // The session takes the open window over.
    if (status.phase !== 'idle') preview = false;
    const shown = (status.phase !== 'idle' || preview) && !!texts, { sentences } = overlay.style;
    overlay.show(shown ? { phase: status.phase, microphone: !preview && !!status.session && status.session.capture !== 'system', preview, standby: status.standby, display: status.display, texts: texts!, units: preview ? sampleUnits(texts!, sentences) : service.recent(8) } : null);
    keys.follow({ ...status, preview });
  };
  const notes = new TranscriptNotes();
  const history = new TranscriptStore(path.join(root, 'history'), box);
  const records = new SessionRecords(history, () => service.notify());
  const service: RealtimeService = new RealtimeService({
    recordState: () => ({ recording: records.state, activeRecord: records.currentId }),
    onSession: session => {
      void records.release();
      if (session) records.begin(session);
    },
    source: new HostFrameSource({
      preloadPath: path.join(options.preloadDirectory, 'audio-recorder-host.mjs'), loadPage: window => options.loadPage(window, 'audio-recorder-host.html'),
      platform, log, synthetic: test !== null, partition: 'realtime-subtitles-host',
    }),
    createTask: (task, handlers) => new DashScopeSpeechTask({ ...task, log }, handlers),
    resolveKey: region => connections.resolve(region), urls,
    power: { start: () => powerSaveBlocker.start('prevent-app-suspension'), stop: id => { if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id); } },
    now: () => performance.now(), epoch: () => Date.now(), newId: () => randomUUID(),
    surroundings: () => ({ connections: connections.list(), canSaveKey: connections.canSave, overlay: overlay.style, preview, lockShortcut: keys.lock, shortcuts: keys.state() }),
    // Following the session changes the shortcut the status speaks of.
    emitStatus: status => { follow(status); send(REALTIME_EVENTS.status, { ...status, preview, lockShortcut: keys.lock, shortcuts: keys.state() }); },
    emitCues: event => {
      const status = service.status();
      records.update(status.session, event);
      follow(status);
      send(REALTIME_EVENTS.cues, event);
    },
    log,
  });

  const ready = Promise.all([connections.load(), overlay.load(), keys.load()])
    .then(() => keys.follow(service.status())).catch(error => log('The settings could not be read.', error));
  /** Once per window: with it gone, the subtitles are all that shows a session runs. */
  const watched = new WeakSet<BrowserWindow>();
  const watch = () => {
    const window = getWindow();
    if (!window || watched.has(window)) return;
    watched.add(window);
    window.webContents.on('did-start-navigation', (_event, _url, inPlace, main) => { if (main && !inPlace) { notes.close(); keys.releaseHold(); } });
    window.webContents.on('render-process-gone', () => { notes.close(); keys.releaseHold(); });
    window.once('closed', () => { notes.close(); keys.releaseHold(); if (service.busy) overlay.setStyle({ visible: true }); });
  };
  const handoff = path.join(root, 'studio');
  // Left behind when the application did not end the usual way.
  const dropHandoff = () => rm(handoff, { recursive: true, force: true }).catch(error => log('The files for Subtitle Studio could not be removed.', error));
  void dropHandoff();
  const written = (content: Parsed<'exportSubtitles'>['content'], format: ExportFormat) => {
    const result = exportSubtitles(records.exportUnits(service.snapshot()), content, format);
    if (!result.cues) throw new RealtimeError('nothing_to_export');
    return result;
  };
  /** Whole or not at all. */
  const write = async (file: string, text: string | Buffer) => {
    const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID().slice(0, 8)}.partial`);
    try { await writeFile(temporary, text, { flag: 'wx', mode: 0o600 }); await rename(temporary, file); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') await rm(temporary, { force: true }).catch(() => undefined);
      log('The subtitles could not be saved.', code);
      throw new RealtimeError('save_failed');
    }
  };
  let exporting = false;
  const saveAs = async (title: string, format: string, render: () => Promise<string | Buffer>, missing: number) => {
    const window = getWindow();
    if (exporting || !window) throw new RealtimeError('busy');
    exporting = true;
    try {
      const { canceled, filePath } = await dialog.showSaveDialog(window, {
        defaultPath: path.join(app.getPath('documents'), title + '.' + format), filters: [{ name: format.toUpperCase(), extensions: [format] }],
      });
      if (canceled || !filePath) return null;
      await write(filePath, await render());
      return { fileName: path.basename(filePath), path: filePath, missing };
    } catch { throw new RealtimeError('save_failed'); }
    finally { exporting = false; }
  };
  let testing = false;
  const handlers: RealtimeHandlers = {
    getSnapshot: async () => { watch(); return service.snapshot(); },
    changeShortcut: async request => { watch(); await keys.change(request); return {}; },
    showMain: async () => { options.openWindow(); return {}; },
    listInputs: async () => service.listInputs(),
    start: async request => {
      if (testing) throw new RealtimeError('busy');
      if (!service.busy) { texts = request.texts; overlay.setStyle({ visible: true, locked: false }); }
      watch();
      await service.start(request);
      return {};
    },
    pause: async () => { await service.pause(); return {}; },
    resume: async ({ limits }) => { await service.resume(limits); return {}; },
    stop: async () => { await service.stop(); await records.flush(); return {}; },
    makeNotes: async request => {
      watch();
      return notes.run(request, async () => {
        const { source } = request;
        if ('recordId' in source) {
          const record = await handlers.readRecord({ id: source.recordId });
          if (record.info.updatedAt !== source.updatedAt) throw new RealtimeError('record_changed');
          return record.lines;
        }
        if (service.status().session?.id !== source.sessionId) throw new RealtimeError('invalid_request');
        return toLines(unitsOf(service.cues()));
      });
    },
    closeNotes: async ({ id }) => { notes.close(id); return {}; },
    exportNotes: async ({ id, format, name, labels }) => {
      const title = exportName(name, Date.now());
      const doc = notes.document(id, title, labels);
      return saveAs(title, format, () => renderDocument(doc, format), 0);
    },
    saveRecord: async ({ sessionId }) => {
      const snapshot = service.snapshot();
      if (sessionId !== snapshot.status.session?.id) throw new RealtimeError('invalid_request');
      return records.save(snapshot);
    },
    listRecords: async () => {
      await records.flush();
      try { return await history.list(); } catch { throw new RealtimeError('save_failed'); }
    },
    readRecord: async ({ id }) => {
      try { return await history.read(id); } catch { throw new RealtimeError('save_failed'); }
    },
    deleteRecord: async ({ id }) => {
      try { await records.delete(id, service.busy); return {}; }
      catch (error) { throw error instanceof RealtimeError ? error : new RealtimeError('save_failed'); }
    },
    editSpeaker: async input => {
      service.editSpeaker(input);
      const { edit } = input;
      if (edit.action === 'rename') records.renameSpeaker({ id: edit.id, name: edit.name || undefined });
      return {};
    },
    setDisplay: async ({ display }) => { service.setDisplay(display); return {}; },
    setOverlay: async change => { if (change.visible !== false || !closePreview()) overlay.setStyle(change); return {}; },
    resetOverlay: async () => { overlay.reset(); return {}; },
    adjustOverlay: async request => {
      texts = request.texts;
      if (!service.busy) { preview = true; service.setDisplay(request.display); }
      service.notify();
      overlay.adjust(true);
      return {};
    },
    closePreview: async () => { closePreview(); return {}; },
    translate: async ({ unit }) => ({ units: service.translate(unit) }),
    clear: async () => { service.clear(); return {}; },
    saveConnection: async ({ region, workspaceId, apiKey }) => { const stored = await connections.save(region, workspaceId, apiKey); service.notify(); return { stored }; },
    forgetKey: async ({ region }) => { await connections.forget(region); service.notify(); return {}; },
    testConnection: async ({ region, model }) => {
      if (testing || service.busy) throw new RealtimeError('busy');
      const key = connections.resolve(region);
      if (typeof key === 'string') throw new RealtimeError(key === 'missing' ? 'key_missing' : 'key_unreadable');
      testing = true;
      const { speech, translation } = urls(region, key.workspaceId);
      try {
        const settings = { language: 'ja' as const, sentenceSilence: 800 as SentenceSilence, hotwords: {} };
        const task = new DashScopeSpeechTask({ url: speech, apiKey: key.apiKey, settings, log }, { onResults: () => undefined, onBilled: () => undefined, onEnd: () => undefined });
        const [heard, translated] = await Promise.all([
          // Opened and closed without any sound: nothing is billed.
          task.start().then(() => { void task.finish(); return null; }, (error: unknown) => error instanceof SpeechError ? error.failure.code : 'unknown' as const),
          model === null ? null : new QwenMtTranslator({ url: translation, apiKey: key.apiKey, model, source: 'ja', target: 'zh-Hans', scene: 'general' })
            .translate({ text: 'こんにちは', terms: [], before: [] }, AbortSignal.timeout(20_000)).then(() => null, (error: unknown) => error instanceof TranslationError ? error.code : 'unknown' as const),
        ]);
        return { speech: heard, translation: translated };
      } finally { testing = false; }
    },
    exportSubtitles: async ({ format, content, name, record: selection }) => {
      // Freeze one document at click time. A session change while the dialog is open cannot
      // substitute another user's conversation, and no file path comes from the page.
      const record = selection ? await handlers.readRecord({ id: selection.recordId }) : null;
      if (selection && selection.updatedAt !== record?.info.updatedAt) throw new RealtimeError('record_changed');
      const startedAt = record?.info.startedAt ?? service.status().session?.startedAt;
      if (startedAt === undefined) throw new RealtimeError('nothing_to_export');
      const title = exportName(name, startedAt);
      const units = record ? restoredUnits(record) : records.exportUnits(service.snapshot());
      const subtitles = format === 'srt' || format === 'vtt' ? exportSubtitles(units, content, format) : null;
      const doc = subtitles ? null : documentOf(title, record?.lines ?? toLines(units), content);
      if (!(subtitles?.cues ?? doc?.rows.length)) throw new RealtimeError('nothing_to_export');
      return saveAs(title, format, async () => format === 'srt' || format === 'vtt'
        ? subtitles!.text : renderDocument(doc!, format), subtitles?.missing ?? doc!.missing);
    },
    prepareStudio: async ({ content, name }) => {
      const { text, missing } = written(content, 'srt');
      const folder = path.join(handoff, randomUUID());
      await mkdir(folder, { recursive: true });
      const file = path.join(folder, `${exportName(name, service.status().session?.startedAt ?? Date.now())}.srt`);
      await write(file, text);
      return { path: file, missing };
    },
    openPrivacySettings: async ({ microphone }) => {
      if (platform !== 'darwin') throw new RealtimeError('platform_unsupported');
      await shell.openExternal(microphone ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone' : MAC_AUDIO_PRIVACY_URL);
      return {};
    },
  };
  const registration = registerRealtimeIpc(ipcMain, handlers, ready, trust);
  const onSleep = () => { service.pause('sleep').catch(error => log('The session could not pause for sleep.', error)); };
  powerMonitor.on('suspend', onSleep);

  let stopping: Promise<void> | undefined;
  return {
    shutdown: () => stopping ??= (async () => {
      registration.close();
      notes.close();
      powerMonitor.removeListener('suspend', onSleep);
      await keys.close();
      try { await service.shutdown(); } catch (error) { log('The session did not shut down cleanly.', error); }
      await records.release();
      overlay.dispose();
      await dropHandoff();
    })(),
  };
}
