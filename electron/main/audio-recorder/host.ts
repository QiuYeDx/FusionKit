import { BrowserWindow, ipcMain, session as electronSession, type IpcMainEvent, type Session, type WebContents } from 'electron';
import { RECORDER_HOST_CHANNELS as C } from '../../../src/audio-recorder/channels';
import { inputDeviceSchema, type InputDevice, type RecorderErrorCode } from '../../../src/audio-recorder/contract';
import type { PcmBlock } from './pcm';
import { SourceStartError, type PcmFrameSource, type SourceEndReason, type SourceFormat, type SourceOrigin, type SourceStart } from './source';

/**
 * The capture backend of the first increment (design D-2, §5): a hidden window with its own
 * session that asks Chromium for the system sound. It is created for one recording and destroyed
 * when the recording stops.
 *
 * Only this window's session answers a display-media request, and it answers only the page of the
 * window itself, only while a start is pending: the application's own session has no such handler,
 * so no page of the application can ask for the system sound. The page is also the "video source"
 * of the request (`request.frame`), so no screen is captured (docs/features/audio-recorder/discovery.md §4).
 */

export const HOST_PARTITION = 'audio-recorder-host';

const CAPTURE_WINDOWS = new WeakSet<BrowserWindow>();
/** True for the hidden capture window: it is not a window of the application for quit/focus decisions. */
export function isCaptureWindow(window: BrowserWindow): boolean {
  return CAPTURE_WINDOWS.has(window);
}
/** The same for the hidden windows of the screen recorder. */
export function markCaptureWindow(window: BrowserWindow): void {
  CAPTURE_WINDOWS.add(window);
}
const READY_TIMEOUT_MS = 10_000;
const START_TIMEOUT_MS = 15_000;
/** The first time, macOS asks the user whether the application may record the system sound: that takes as long as they need. */
const MAC_START_TIMEOUT_MS = 120_000;

export interface HostOptions {
  /** Absolute path of the host preload bundle. */
  preloadPath: string;
  /** Loads the capture page into the window: the dev server's page or the packaged file. */
  loadPage: (window: BrowserWindow) => Promise<void>;
  /** A tone instead of the system sound. Test builds only; the caller decides, never user input. */
  synthetic?: boolean;
  platform?: NodeJS.Platform | string;
  /** The session of the capture page. Two captures at a time need one each: a session has a single display-media handler. */
  partition?: string;
  log?: (message: string, error?: unknown) => void;
}

interface Pending {
  resolve: (format: SourceStart) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** The sender must be the capture window's own top frame. */
function isFromWindow(event: IpcMainEvent, window: BrowserWindow | null): boolean {
  if (!window || window.isDestroyed()) return false;
  return event.sender === window.webContents && !!event.senderFrame && event.senderFrame === window.webContents.mainFrame;
}

/** An IPC payload of PCM as float32 samples; anything else is dropped. */
export function pcmFromIpc(payload: unknown): Float32Array | null {
  let bytes: Uint8Array | null = null;
  if (payload instanceof ArrayBuffer) bytes = new Uint8Array(payload);
  else if (ArrayBuffer.isView(payload)) bytes = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
  if (!bytes || bytes.byteLength === 0 || bytes.byteLength % 8 !== 0 || bytes.byteLength > 4 * 1024 * 1024) return null;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Float32Array(copy.buffer);
}

export class HostFrameSource implements PcmFrameSource {
  readonly #options: HostOptions;
  readonly #log: (message: string, error?: unknown) => void;
  #window: BrowserWindow | null = null;
  #ready: Promise<void> | null = null;
  #readyResolve: (() => void) | null = null;
  #pending: Pending | null = null;
  #format: SourceFormat | null = null;
  #awaitingDisplayRequest = false;
  #inputId?: string;
  #dual = false;
  #epoch = 0;
  #paused = false;

  setPaused(paused: boolean) {
    this.#paused = paused;
    const epoch = ++this.#epoch;
    const window = this.#window;
    if (window && !window.isDestroyed()) {
      try { window.webContents.send(C.command, { type: 'gate', paused, epoch }); }
      catch (error) { this.#log('Capture gate unavailable.', error); }
    }
  }
  #listing?: { resolve: (devices: InputDevice[]) => void; reject: (error: Error) => void };
  #stopping = false;
  #onBlock: ((block: PcmBlock) => void) | null = null;
  #onEnd: ((reason: SourceEndReason) => void) | null = null;
  #listening = false;
  #session: Session | null = null;

  constructor(options: HostOptions) {
    this.#options = options;
    this.#log = options.log ?? (() => undefined);
  }

  setBlockListener(listener: ((block: PcmBlock) => void) | null) { this.#onBlock = listener; }
  setEndListener(listener: ((reason: SourceEndReason) => void) | null) { this.#onEnd = listener; }

  readonly #onReady = (event: IpcMainEvent) => {
    if (!isFromWindow(event, this.#window)) return;
    this.#readyResolve?.();
  };

  readonly #onStarted = (event: IpcMainEvent, payload: unknown) => {
    if (!isFromWindow(event, this.#window) || !this.#pending) return;
    const { sampleRate, channels, originSampleRate, originChannels } = (payload ?? {}) as Partial<SourceFormat> & { originSampleRate?: unknown; originChannels?: unknown };
    const pending = this.#pending;
    if (!Number.isInteger(sampleRate) || !Number.isInteger(channels) || channels !== 2 || (sampleRate as number) < 8_000 || (sampleRate as number) > 192_000) {
      this.#settle(pending, new Error('The capture page reported an unusable format.'));
      return;
    }
    this.#format = { sampleRate: sampleRate as number, channels: channels as number };
    // What the system reports is information only; a value that makes no sense is read as unknown.
    const origin: SourceOrigin = {
      sampleRate: Number.isInteger(originSampleRate) && (originSampleRate as number) >= 8_000 && (originSampleRate as number) <= 384_000 ? originSampleRate as number : null,
      channels: Number.isInteger(originChannels) && (originChannels as number) >= 1 && (originChannels as number) <= 8 ? originChannels as number : null,
    };
    if (this.#inputId) {
      const data = payload as { inputId?: string; inputLabel?: string };
      const parsed = inputDeviceSchema.safeParse({ id: data.inputId, label: data.inputLabel });
      if (!parsed.success || (this.#inputId !== 'default' && parsed.data.id !== this.#inputId)) {
        this.#settle(pending, new SourceStartError('input_missing', 'The selected input is unavailable.'));
        return;
      }
      this.#settle(pending, { ...this.#format, origin, input: parsed.data });
    } else this.#settle(pending, { ...this.#format, origin });
  };

  readonly #onInputs = (event: IpcMainEvent, payload: unknown) => {
    if (!isFromWindow(event, this.#window) || !this.#listing) return;
    const parsed = inputDeviceSchema.array().max(256).safeParse(payload);
    if (parsed.success) this.#listing.resolve(parsed.data);
    else this.#listing.reject(new Error('Invalid input list.'));
  };

  readonly #onPcm = (event: IpcMainEvent, payload: unknown) => {
    if (!isFromWindow(event, this.#window) || !this.#format || this.#stopping) return;
    // Only the audio thread can label a block. Old messages may arrive after a rapid resume.
    const block = payload as { epoch?: unknown; system?: unknown; sequence?: number } | null;
    if (this.#paused || block?.epoch !== this.#epoch) return;
    if (this.#dual) {
      const pair = payload as { system?: unknown; input?: unknown; sequence: number; missing: number };
      if (!pair || !Number.isSafeInteger(pair.sequence) || pair.sequence < 0 || ![0, 1, 2, 3].includes(pair.missing)) return;
      const samples = pcmFromIpc(pair.system), input = pcmFromIpc(pair.input);
      if (samples && input && input.length === samples.length && samples.length === 9600) {
        this.#onBlock?.({ samples, input, sequence: pair.sequence, missing: pair.missing, sampleRate: 48000, channels: 2 });
      }
      return;
    }
    const samples = pcmFromIpc(block.system);
    if (samples && Number.isSafeInteger(block.sequence) && block.sequence! >= 0)
      this.#onBlock?.({ samples, sequence: block.sequence, sampleRate: this.#format.sampleRate, channels: this.#format.channels });
  };

  readonly #onEnded = (event: IpcMainEvent) => {
    if (!isFromWindow(event, this.#window) || this.#stopping) return;
    this.#format = null;
    this.#onEnd?.('track_ended');
  };

  readonly #onFailed = (event: IpcMainEvent, payload: unknown) => {
    if (!isFromWindow(event, this.#window)) return;
    if (this.#listing) { this.#listing.reject(new Error('Cannot list inputs.')); return; }
    if (!this.#pending) return;
    const message = typeof (payload as { message?: unknown } | null)?.message === 'string' ? (payload as { message: string }).message : 'Capture failed.';
    if (this.#dual && message.startsWith('System:')) {
      this.#settle(this.#pending, new SourceStartError(/NotAllowedError|TrackRefusedError/.test(message) ? 'permission_denied' : 'capture_failed', 'System capture failed.'));
      return;
    }
    if (this.#inputId) {
      const code: RecorderErrorCode = /^(NotAllowedError|SecurityError|TrackRefusedError):/.test(message) ? 'input_denied'
        : /^(NotFoundError|OverconstrainedError):/.test(message) ? 'input_missing'
        : /^(NotReadableError|AbortError):/.test(message) ? 'input_busy' : 'input_failed';
      this.#settle(this.#pending, new SourceStartError(code, 'Cannot open the selected input.'));
      return;
    }
    // macOS refuses without an error: the page gets a track that has already ended (public/audio-recorder-host.js).
    const refused = this.#options.platform === 'darwin' && /^(?:TrackRefusedError|NotAllowedError):/.test(message);
    this.#settle(this.#pending, refused ? new SourceStartError('permission_denied', message) : new Error(message));
  };

  #settle(pending: Pending, outcome: SourceStart | Error) {
    if (this.#pending !== pending) return;
    this.#pending = null;
    this.#awaitingDisplayRequest = false;
    clearTimeout(pending.timer);
    if (outcome instanceof Error) pending.reject(outcome);
    else pending.resolve(outcome);
  }

  #listen() {
    if (this.#listening) return;
    this.#listening = true;
    ipcMain.on(C.ready, this.#onReady);
    ipcMain.on(C.inputs, this.#onInputs);
    ipcMain.on(C.started, this.#onStarted);
    ipcMain.on(C.pcm, this.#onPcm);
    ipcMain.on(C.ended, this.#onEnded);
    ipcMain.on(C.failed, this.#onFailed);
  }

  #unlisten() {
    if (!this.#listening) return;
    this.#listening = false;
    ipcMain.removeListener(C.ready, this.#onReady);
    ipcMain.removeListener(C.inputs, this.#onInputs);
    ipcMain.removeListener(C.started, this.#onStarted);
    ipcMain.removeListener(C.pcm, this.#onPcm);
    ipcMain.removeListener(C.ended, this.#onEnded);
    ipcMain.removeListener(C.failed, this.#onFailed);
  }

  #secureSession(): Session {
    const hostSession = electronSession.fromPartition(this.#options.partition ?? HOST_PARTITION);
    if (this.#session === hostSession) return hostSession;
    this.#session = hostSession;
    const isHost = (contents: WebContents | null) => !!contents && !!this.#window && !this.#window.isDestroyed() && contents === this.#window.webContents;
    // Enumeration can reveal labels in this isolated host but must never authorize opening a stream.
    hostSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      if (!isHost(contents) || !details.isMainFrame || (!this.#pending && !(this.#dual && this.#format)) || this.#options.synthetic) return callback(false);
      if (this.#dual && permission === 'display-capture') return callback(true);
      if (this.#inputId) {
        const types = 'mediaTypes' in details ? details.mediaTypes : undefined;
        return callback(permission === 'media' && types?.length === 1 && types[0] === 'audio');
      }
      callback(permission === 'display-capture' || permission === 'media');
    });
    hostSession.setPermissionCheckHandler((contents, permission, _origin, details) => {
      if (!isHost(contents) || details.isMainFrame === false || this.#options.synthetic) return false;
      if (this.#dual && String(permission) === 'display-capture') return !!(this.#pending || this.#format);
      if (this.#listing || this.#inputId) return permission === 'media' && details.mediaType === 'audio';
      return !!this.#pending && ['display-capture', 'media'].includes(permission);
    });
    hostSession.setDisplayMediaRequestHandler((request, callback) => {
      const window = this.#window;
      const frame = request.frame;
      const own = !!window && !window.isDestroyed() && !!frame && frame.processId === window.webContents.mainFrame.processId
        && frame.routingId === window.webContents.mainFrame.routingId;
      if (!own || !(this.#awaitingDisplayRequest || (this.#dual && this.#format && !this.#options.synthetic)) || !frame) { callback({}); return; }
      this.#awaitingDisplayRequest = false;
      callback({ video: frame, audio: 'loopback' });
    });
    return hostSession;
  }

  async #ensureWindow(): Promise<BrowserWindow> {
    if (this.#window && !this.#window.isDestroyed() && this.#ready) {
      const existing = this.#window;
      await this.#ready;
      return existing;
    }
    this.#listen();
    const hostSession = this.#secureSession();
    const window = new BrowserWindow({
      show: false, width: 320, height: 240, skipTaskbar: true, focusable: false, webPreferences: {
        session: hostSession, preload: this.#options.preloadPath, sandbox: true, contextIsolation: true, nodeIntegration: false,
        backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', spellcheck: false, webSecurity: true,
      },
    });
    this.#window = window;
    CAPTURE_WINDOWS.add(window);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.webContents.on('will-attach-webview', event => event.preventDefault());
    window.webContents.setAudioMuted(false);
    window.webContents.on('render-process-gone', (_event, details) => {
      if (this.#window !== window || this.#stopping) return;
      this.#log(`The capture window's process is gone (${details.reason}).`);
      this.#listing?.reject(new Error('Input enumeration interrupted.'));
      this.#format = null;
      // The page is dead: drop the window so a restart builds a new one.
      void this.#destroyWindow();
      if (this.#pending) this.#settle(this.#pending, new Error('The capture window crashed.'));
      else this.#onEnd?.('host_crashed');
    });
    window.once('closed', () => { if (this.#window === window) this.#window = null; });
    this.#ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The capture window did not become ready.')), READY_TIMEOUT_MS);
      this.#readyResolve = () => { clearTimeout(timer); resolve(); };
    });
    const ready = this.#ready;
    ready.catch(() => undefined);
    try {
      // Destroying the window must also interrupt a load that has not resolved yet.
      const closed = new Promise<never>((_, reject) => window.once('closed', () => reject(new Error('Capture closed.'))));
      await Promise.race([Promise.all([this.#options.loadPage(window), ready]), closed]);
      return window;
    } catch (error) {
      if (this.#window === window) await this.#destroyWindow();
      throw error;
    }
  }

  async listInputs(): Promise<InputDevice[]> {
    if (this.#format || this.#pending || this.#listing) throw new Error('Capture is busy.');
    this.#stopping = false;
    const window = await this.#ensureWindow();
    if (window !== this.#window || window.isDestroyed()) throw new Error('The capture window is gone.');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<InputDevice[]>((resolve, reject) => {
        this.#listing = { resolve, reject };
        timer = setTimeout(() => reject(new Error('Input enumeration timed out.')), READY_TIMEOUT_MS);
        window.webContents.send(C.command, { type: 'list', synthetic: this.#options.synthetic === true });
      });
    } finally {
      clearTimeout(timer);
      this.#listing = undefined;
      if (window === this.#window) await this.stop();
    }
  }

  async start(options: { excludeOwnAudio: boolean; inputId?: string; dual?: boolean; paused?: boolean }): Promise<SourceStart> {
    this.#paused = !!options.paused;
    ++this.#epoch;
    this.#stopping = false;
    const window = await this.#ensureWindow();
    if (this.#window !== window || window.isDestroyed()) throw new Error('The capture window is gone.');
    if (this.#pending) throw new Error('A capture is already starting.');
    const format = await new Promise<SourceStart>((resolve, reject) => {
      const timer = setTimeout(() => { if (this.#pending) this.#settle(this.#pending, new Error('Capture did not start in time.')); }, this.#options.platform === 'darwin' ? MAC_START_TIMEOUT_MS : START_TIMEOUT_MS);
      this.#pending = { resolve, reject, timer };
      this.#inputId = options.inputId;
      this.#dual = !!options.dual && !!options.inputId;
      this.#awaitingDisplayRequest = (!options.inputId || this.#dual) && !this.#options.synthetic;
      window.webContents.send(C.command, { type: 'start', epoch: this.#epoch, paused: this.#paused, inputId: options.inputId, ...(this.#dual ? { dual: true } : {}), restrictOwnAudio: options.excludeOwnAudio, synthetic: this.#options.synthetic === true });
    }).catch(async error => {
      if (this.#window === window) await this.stop();
      throw error;
    });
    return format;
  }

  async stop(): Promise<void> {
    this.#stopping = true;
    this.#listing?.reject(new Error('Input enumeration stopped.'));
    this.#inputId = undefined;
    this.#dual = false;
    this.#format = null;
    this.#awaitingDisplayRequest = false;
    if (this.#pending) this.#settle(this.#pending, new Error('Capture was stopped.'));
    await this.#destroyWindow();
    this.#unlisten();
  }

  async #destroyWindow(): Promise<void> {
    const window = this.#window;
    this.#window = null;
    this.#readyResolve?.();
    this.#ready = null;
    this.#readyResolve = null;
    if (!window || window.isDestroyed()) return;
    try { window.webContents.send(C.command, { type: 'stop' }); } catch { /* the page is already gone */ }
    window.destroy();
  }
}
