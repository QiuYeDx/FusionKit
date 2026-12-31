import { BrowserWindow, ipcMain, session as electronSession, type IpcMainEvent, type Session, type WebContents } from 'electron';
import { z } from 'zod';
import { SCREEN_HOST_CHANNELS as C } from '../../../src/screen-recorder/channels';
import { BOXES, bitsPerPixelSecond, MAX_VIDEO_BITS, inputDeviceSchema, type InputDevice, type ScreenErrorCode, type ScreenProgress, type ScreenStart } from '../../../src/screen-recorder/contract';
import { markCaptureWindow } from '../audio-recorder/host';
import { ScreenRecorderError } from './errors';

/**
 * The hidden window that captures and encodes one recording (docs/features/screen-recorder/design.md §4). It
 * has a session of its own, and only that session answers display-media requests: with the picture source the
 * service chose, or, for the system sound, with the page itself as the picture. The application's own
 * session has no such handler, so no page of the application can capture a screen.
 */

const PARTITION = 'screen-recorder-host';
const READY_MS = 10_000;
const ACQUIRE_MS = 20_000;
/** macOS may ask the user about the sound or the microphone first: that takes as long as they need. */
const MAC_ACQUIRE_MS = 120_000;
/** The page itself waits up to 10 s for the encoder and 8 s for the end. */
const STOP_MS = 20_000;
const MAX_CHUNK_BYTES = 256 * 1024 * 1024;

export const acquiredSchema = z.object({
  width: z.number().int().min(2).max(8192), height: z.number().int().min(2).max(8192),
  container: z.enum(['mp4', 'webm']), audio: z.enum(['aac', 'opus']).nullable(),
}).strict();
export type Acquired = z.infer<typeof acquiredSchema>;
const peak = z.number().min(0).max(1).nullable();
const progressSchema = z.object({ recordedMs: z.number().int().nonnegative(), system: peak, microphone: peak, systemLost: z.boolean(), microphoneLost: z.boolean(),
  slowedTo: z.number().int().positive().nullable(), capturedFps: z.number().int().nonnegative().nullable(), captureSlow: z.boolean() }).strict();
export type HostProgress = Omit<ScreenProgress, 'bytes'>;

export type CaptureRequest = Pick<ScreenStart, 'region' | 'systemSound' | 'microphoneId' | 'resolution' | 'fps' | 'quality'> & { source: { id: string; name: string } };

/** What the service needs of the capture; tests replace it. */
export interface ScreenCapture {
  onChunk: ((data: Uint8Array) => void) | null;
  onProgress: ((progress: HostProgress) => void) | null;
  /** The recording cannot go on; what was written stays. */
  onLost: (() => void) | null;
  listMicrophones(): Promise<InputDevice[]>;
  acquire(request: CaptureRequest): Promise<Acquired>;
  begin(): void;
  pause(): void;
  resume(): void;
  mute(muted: boolean): void;
  /** Resolves with the length once every chunk has been delivered; null if the page did not answer. */
  stop(): Promise<number | null>;
  /** Drops the capture and its window at once. */
  close(): void;
}

export interface HostOptions {
  preloadPath: string;
  loadPage: (window: BrowserWindow) => Promise<void>;
  /** Test builds only: a drawn picture and tones instead of a screen and its sound. */
  synthetic: boolean;
  platform: NodeJS.Platform | string;
  log: (message: string, error?: unknown) => void;
}

/** The code for a capture that did not start, by what the page was opening and how that failed. */
export function captureErrorCode(stage: unknown, name: unknown): ScreenErrorCode {
  const refused = name === 'NotAllowedError' || name === 'SecurityError';
  if (stage === 'sound') return refused ? 'sound_denied' : 'capture_failed';
  if (stage === 'microphone') return refused ? 'mic_denied' : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'mic_missing' : 'capture_failed';
  if (stage === 'picture') return refused ? 'screen_denied' : name === 'NotFoundError' || name === 'AbortError' ? 'source_missing' : 'capture_failed';
  return 'capture_failed';
}

interface Waiting<T> { resolve: (value: T) => void; reject: (error: Error) => void }

export class ScreenCaptureHost implements ScreenCapture {
  readonly #options: HostOptions;
  onChunk: ScreenCapture['onChunk'] = null;
  onProgress: ScreenCapture['onProgress'] = null;
  onLost: ScreenCapture['onLost'] = null;
  #window: BrowserWindow | null = null;
  #session: Session | null = null;
  #ready: Waiting<void> | null = null;
  #inputs: Waiting<InputDevice[]> | null = null;
  #acquiring: Waiting<Acquired> | null = null;
  #stopping: ((durationMs: number | null) => void) | null = null;
  /** What the open capture may ask Chromium for; null outside a capture. */
  #request: CaptureRequest | null = null;
  #sequence = 0;

  constructor(options: HostOptions) { this.#options = options; }

  readonly #handlers: Record<Exclude<keyof typeof C, 'command'>, (payload: unknown) => void> = {
    ready: () => this.#ready?.resolve(),
    inputs: payload => {
      const parsed = inputDeviceSchema.array().max(256).safeParse(payload);
      this.#inputs?.resolve(parsed.success ? parsed.data : []);
    },
    acquired: payload => {
      const parsed = acquiredSchema.safeParse(payload);
      if (parsed.success) this.#acquiring?.resolve(parsed.data);
      else this.#acquiring?.reject(new ScreenRecorderError('capture_failed', 'The capture reported an unusable format.'));
    },
    chunk: payload => {
      const { sequence, data } = (payload ?? {}) as { sequence?: unknown; data?: unknown };
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null;
      if (!bytes?.byteLength || bytes.byteLength > MAX_CHUNK_BYTES) return;
      // A piece that is missing makes everything after it unreadable.
      if (sequence !== this.#sequence) { this.#options.log(`Piece ${String(sequence)} came instead of ${this.#sequence}.`); this.onLost?.(); return; }
      this.#sequence += 1;
      this.onChunk?.(bytes);
    },
    progress: payload => { const parsed = progressSchema.safeParse(payload); if (parsed.success) this.onProgress?.(parsed.data); },
    stopped: payload => {
      const duration = (payload as { durationMs?: unknown } | null)?.durationMs;
      this.#stopping?.(Number.isInteger(duration) && (duration as number) >= 0 ? duration as number : null);
    },
    ended: () => { if (!this.#stopping) this.onLost?.(); },
    failed: payload => {
      const { stage, name, message } = (payload ?? {}) as Record<string, unknown>;
      this.#options.log(`Capture failed (${String(stage)}): ${String(name)} ${String(message).slice(0, 300)}`);
      this.#acquiring?.reject(new ScreenRecorderError(captureErrorCode(stage, name), 'The capture did not start.'));
    },
  };
  readonly #listeners = Object.entries(this.#handlers).map(([key, handle]) => [C[key as keyof typeof C], (event: IpcMainEvent, payload: unknown) => {
    const window = this.#window;
    if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) return;
    handle(payload);
  }] as const);

  #secureSession(): Session {
    if (this.#session) return this.#session;
    const own = this.#session = electronSession.fromPartition(PARTITION);
    const isHost = (contents: WebContents | null) => !!contents && !!this.#window && !this.#window.isDestroyed() && contents === this.#window.webContents;
    const allowed = (contents: WebContents | null, permission: string, types: readonly (string | undefined)[]) => {
      if (this.#options.synthetic || !isHost(contents)) return false;
      if (permission === 'display-capture') return !!this.#request;
      // Listing the microphones shows their names, but opens none.
      if (permission === 'media') return types.includes('audio') ? !!this.#request || !!this.#inputs : !!this.#request;
      return false;
    };
    own.setPermissionRequestHandler((contents, permission, callback, details) =>
      callback(details.isMainFrame && !!this.#request && allowed(contents, permission, 'mediaTypes' in details ? details.mediaTypes ?? [] : [])));
    own.setPermissionCheckHandler((contents, permission, _origin, details) => details.isMainFrame !== false && allowed(contents, permission, [details.mediaType]));
    own.setDisplayMediaRequestHandler((request, callback) => {
      const frame = request.frame, main = isHost(this.#window?.webContents ?? null) ? this.#window!.webContents.mainFrame : null;
      if (!frame || !main || !this.#request || this.#options.synthetic || frame.processId !== main.processId || frame.routingId !== main.routingId) { callback({}); return; }
      if (!request.audioRequested) callback({ video: this.#request.source });
      else if (this.#request.systemSound) callback({ video: frame, audio: 'loopback' });
      else callback({});
    });
    return own;
  }

  async #open(): Promise<BrowserWindow> {
    this.close();
    for (const [channel, listener] of this.#listeners) ipcMain.on(channel, listener);
    const window = new BrowserWindow({
      show: false, width: 320, height: 240, skipTaskbar: true, focusable: false, webPreferences: {
        session: this.#secureSession(), preload: this.#options.preloadPath, sandbox: true, contextIsolation: true, nodeIntegration: false,
        backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', spellcheck: false, webSecurity: true,
      },
    });
    this.#window = window;
    markCaptureWindow(window);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.webContents.setAudioMuted(false);
    window.webContents.on('render-process-gone', (_event, details) => {
      if (this.#window !== window) return;
      this.#options.log(`The capture window's process is gone (${details.reason}).`);
      const lost = this.#acquiring || this.#stopping ? null : this.onLost;
      this.close();
      lost?.();
    });
    await this.#wait<void>(READY_MS, waiting => { this.#ready = waiting; }, () => { this.#ready = null; }, () => this.#options.loadPage(window));
    return window;
  }

  /** One answer of the page, or a failure after `milliseconds`. */
  async #wait<T>(milliseconds: number, set: (waiting: Waiting<T>) => void, clear: () => void, send: () => unknown): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<T>((resolve, reject) => {
        set({ resolve, reject });
        timer = setTimeout(() => reject(new ScreenRecorderError('capture_failed', 'The capture did not answer in time.')), milliseconds);
        Promise.resolve().then(send).catch(reject);
      });
    } finally { clearTimeout(timer); clear(); }
  }

  #send(command: Record<string, unknown>) {
    const window = this.#window;
    if (window && !window.isDestroyed()) window.webContents.send(C.command, { synthetic: this.#options.synthetic, ...command });
  }

  async listMicrophones(): Promise<InputDevice[]> {
    if (this.#window) throw new ScreenRecorderError('busy', 'A capture is open.');
    try {
      await this.#open();
      return await this.#wait<InputDevice[]>(READY_MS, waiting => { this.#inputs = waiting; }, () => { this.#inputs = null; }, () => this.#send({ type: 'inputs' }));
    } finally { this.close(); }
  }

  async acquire(request: CaptureRequest): Promise<Acquired> {
    if (this.#request) throw new ScreenRecorderError('busy', 'A capture is open.');
    this.#request = request;
    this.#sequence = 0;
    try {
      await this.#open();
      this.#request = request;
      const box = BOXES[request.resolution];
      return await this.#wait<Acquired>(this.#options.platform === 'darwin' ? MAC_ACQUIRE_MS : ACQUIRE_MS,
        waiting => { this.#acquiring = waiting; }, () => { this.#acquiring = null; }, () => this.#send({
          type: 'acquire', region: request.region, systemSound: request.systemSound, microphoneId: request.microphoneId, fps: request.fps,
          box, longSide: Math.max(box.width, box.height), bitsPerPixelSecond: bitsPerPixelSecond(request.fps, request.quality), maxBits: MAX_VIDEO_BITS,
          platform: this.#options.platform,
        }));
    } catch (error) { this.close(); throw error; }
  }

  begin() { this.#send({ type: 'begin' }); }
  pause() { this.#send({ type: 'pause' }); }
  resume() { this.#send({ type: 'resume' }); }
  mute(muted: boolean) { this.#send({ type: 'mute', muted }); }

  async stop(): Promise<number | null> {
    if (!this.#window || this.#window.isDestroyed()) return null;
    const duration = await new Promise<number | null>(resolve => {
      const timer = setTimeout(() => resolve(null), STOP_MS);
      this.#stopping = value => { clearTimeout(timer); resolve(value); };
      this.#send({ type: 'stop' });
    });
    this.#stopping = null;
    this.close();
    return duration;
  }

  close() {
    this.#request = null;
    const window = this.#window;
    this.#window = null;
    for (const [channel, listener] of this.#listeners) ipcMain.removeListener(channel, listener);
    const closed = new ScreenRecorderError('capture_failed', 'The capture was closed.');
    this.#ready?.reject(closed);
    this.#inputs?.reject(closed);
    this.#acquiring?.reject(closed);
    this.#stopping?.(null);
    if (window && !window.isDestroyed()) window.destroy();
  }
}
