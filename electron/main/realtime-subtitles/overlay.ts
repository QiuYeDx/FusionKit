import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BrowserWindow, ipcMain, screen, type IpcMainEvent, type Rectangle } from 'electron';
import { z } from 'zod';
import { REALTIME_OVERLAY_CHANNELS as C } from '../../../src/realtime-subtitles/channels';
import { DEFAULT_OVERLAY, OVERLAY_FONT, overlayStyleSchema, type DisplayMode, type OverlayStyle, type OverlayTexts, type RealtimePhase } from '../../../src/realtime-subtitles/contract';
import type { CueUnit } from '../../../src/realtime-subtitles/cues';
import { markCaptureWindow } from '../audio-recorder/host';

/**
 * The subtitles on the desktop (design §9): a see-through window over the others that never takes the focus.
 * It gets text and how to show it, nothing else, and may only ask for what is on its buttons.
 */
export const OVERLAY_ACTIONS = ['pause', 'stop', 'hide', 'lock', 'larger', 'smaller'] as const;
export type OverlayAction = (typeof OVERLAY_ACTIONS)[number];
export interface OverlayView { phase: RealtimePhase; standby: boolean; display: DisplayMode; texts: OverlayTexts; style: OverlayStyle; units: CueUnit[] }

export const OVERLAY_SIZE = Object.freeze({ minWidth: 320, minHeight: 84, width: 960, height: 168, gap: 48, lost: 150 });
const rectangle = z.object({ x: z.number().int(), y: z.number().int(), width: z.number().int().positive(), height: z.number().int().positive() });
const fileSchema = z.object({ version: z.literal(1), style: overlayStyleSchema.partial().catch({}), bounds: rectangle.nullable().catch(null) });

/** At the bottom of a screen, in the middle. */
export function defaultBounds(area: Rectangle): Rectangle {
  const width = Math.min(OVERLAY_SIZE.width, Math.round(area.width * 0.8)), height = Math.min(OVERLAY_SIZE.height, area.height);
  return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + area.height - height - OVERLAY_SIZE.gap), width, height };
}
/** Whole inside the screen it is mostly on; `areas` is never empty, and the first one is where the user is. */
export function fitBounds(bounds: Rectangle | null, areas: readonly Rectangle[]): Rectangle {
  if (!bounds) return defaultBounds(areas[0]);
  const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
  const away = (one: Rectangle) => Math.hypot(Math.max(one.x - x, 0, x - one.x - one.width), Math.max(one.y - y, 0, y - one.y - one.height));
  const area = areas.reduce((nearest, one) => away(one) < away(nearest) ? one : nearest);
  // Dragged over an edge it comes back to it; far from every screen, the one it was on is gone.
  if (away(area) > OVERLAY_SIZE.lost) return defaultBounds(areas[0]);
  const width = Math.min(area.width, Math.max(OVERLAY_SIZE.minWidth, bounds.width)), height = Math.min(area.height, Math.max(OVERLAY_SIZE.minHeight, bounds.height));
  const limit = (value: number, low: number, high: number) => Math.round(Math.min(high, Math.max(low, value)));
  return { x: limit(bounds.x, area.x, area.x + area.width - width), y: limit(bounds.y, area.y, area.y + area.height - height), width: Math.round(width), height: Math.round(height) };
}

export interface OverlayOptions {
  file: string;
  preloadPath: string;
  loadPage: (window: BrowserWindow) => Promise<void>;
  platform: NodeJS.Platform | string;
  /** False in quiet tests: the window stays where the test mode puts it, off the developer's screen. */
  onScreen: boolean;
  press: (action: Exclude<OverlayAction, 'larger' | 'smaller' | 'lock' | 'hide'>) => void;
  /** The style was changed, here or by the window's own buttons. */
  onStyle: () => void;
  log: (message: string, error?: unknown) => void;
}

const point = z.object({ kind: z.enum(['move', 'resize', 'drag', 'end']), x: z.number(), y: z.number() });

export class SubtitleOverlay {
  readonly #options: OverlayOptions;
  #style: OverlayStyle = { ...DEFAULT_OVERLAY };
  #bounds: Rectangle | null = null;
  #window: BrowserWindow | null = null;
  #ready = false;
  #view: Omit<OverlayView, 'style'> | null = null;
  #drag: { kind: 'move' | 'resize'; x: number; y: number; bounds: Rectangle } | null = null;
  #saving: ReturnType<typeof setTimeout> | null = null;

  constructor(options: OverlayOptions) {
    this.#options = options;
    ipcMain.on(C.ready, this.#onReady);
    ipcMain.on(C.press, this.#onPress);
    ipcMain.on(C.move, this.#onMove);
    ipcMain.on(C.hover, this.#onHover);
  }

  get style(): OverlayStyle { return { ...this.#style }; }

  async load(): Promise<void> {
    try {
      const parsed = fileSchema.safeParse(JSON.parse(await readFile(this.#options.file, 'utf8')));
      if (!parsed.success) return;
      // Locked would leave a first-time user of the day without a way to see why the window ignores them.
      this.#style = { ...this.#style, ...parsed.data.style, visible: true, locked: false };
      this.#bounds = parsed.data.bounds;
    } catch { /* Nothing saved yet. */ }
  }
  #save() {
    if (this.#saving) clearTimeout(this.#saving);
    this.#saving = setTimeout(() => { this.#saving = null; void this.#write(); }, 500);
  }
  async #write() {
    try { await mkdir(path.dirname(this.#options.file), { recursive: true }); await writeFile(this.#options.file, JSON.stringify({ version: 1, style: this.#style, bounds: this.#bounds })); }
    catch (error) { this.#options.log('The place of the subtitle window could not be saved.', error); }
  }

  setStyle(change: Partial<OverlayStyle>) {
    this.#style = { ...this.#style, ...change };
    this.#save();
    this.#apply();
    this.#options.onStyle();
  }
  /** Back to where it began, on the screen the user is at. */
  reset() {
    this.#bounds = null;
    this.#style = { ...DEFAULT_OVERLAY };
    this.#save();
    if (this.#window && !this.#window.isDestroyed()) this.#place(this.#window);
    this.#apply();
    this.#options.onStyle();
  }

  /** What the session shows now; null closes the window. */
  show(view: Omit<OverlayView, 'style'> | null) {
    this.#view = view;
    if (!view) { this.#close(); return; }
    this.#apply();
  }

  #apply() {
    try {
      if (!this.#view) return;
      if (!this.#style.visible) { this.#window?.hide(); this.#send(); return; }
      if (!this.#window || this.#window.isDestroyed()) this.#open();
      else if (this.#ready && !this.#window.isVisible()) this.#window.showInactive();
      this.#window!.setIgnoreMouseEvents(this.#style.locked, { forward: true });
      this.#send();
    } catch (error) { this.#options.log('The subtitle window could not be shown.', error); }
  }

  #areas(): Rectangle[] {
    const here = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    return [here, ...screen.getAllDisplays().filter(display => display.id !== here.id)].map(display => display.workArea);
  }
  #place(window: BrowserWindow) {
    const bounds = fitBounds(this.#bounds, this.#areas());
    if (this.#options.onScreen) window.setBounds(bounds); else window.setSize(bounds.width, bounds.height);
  }

  #open() {
    const { platform, preloadPath, loadPage, onScreen, log } = this.#options;
    const window = new BrowserWindow({
      ...fitBounds(this.#bounds, this.#areas()), show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, roundedCorners: false, focusable: false, acceptFirstMouse: true, title: 'FusionKit', ...(platform === 'darwin' ? { type: 'panel' } : {}),
      webPreferences: { preload: preloadPath, partition: 'realtime-subtitles-overlay', sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
    });
    this.#window = window;
    this.#ready = false;
    markCaptureWindow(window);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    window.once('closed', () => { if (this.#window === window) this.#window = null; });
    window.webContents.once('did-finish-load', () => {
      if (window.isDestroyed() || this.#window !== window) return;
      if (onScreen) {
        window.setAlwaysOnTop(true, 'screen-saver');
        if (platform === 'darwin') window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      }
      this.#place(window);
      this.#ready = true;
      if (this.#style.visible) window.showInactive();
      this.#send();
    });
    void loadPage(window).catch(error => { if (!window.isDestroyed()) log('The subtitle page could not be loaded.', error); });
  }

  #send() {
    if (this.#view && this.#ready && this.#window && !this.#window.isDestroyed()) this.#window.webContents.send(C.view, { ...this.#view, style: this.#style });
  }
  #mine(event: IpcMainEvent) {
    const window = this.#window;
    return !!window && !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame;
  }

  readonly #onReady = (event: IpcMainEvent) => { if (this.#mine(event)) this.#send(); };
  readonly #onPress = (event: IpcMainEvent, action: unknown) => {
    if (!this.#mine(event) || !(OVERLAY_ACTIONS as readonly unknown[]).includes(action)) return;
    const { fontSize, locked } = this.#style;
    if (action === 'larger' || action === 'smaller') this.setStyle({ fontSize: Math.min(OVERLAY_FONT.max, Math.max(OVERLAY_FONT.min, fontSize + (action === 'larger' ? OVERLAY_FONT.step : -OVERLAY_FONT.step))) });
    else if (action === 'lock') this.setStyle({ locked: !locked });
    else if (action === 'hide') this.setStyle({ visible: false });
    else this.#options.press(action as 'pause' | 'stop');
  };
  /** While locked, the pointer is let through everywhere but over the small lock. */
  readonly #onHover = (event: IpcMainEvent, over: unknown) => {
    if (this.#mine(event) && this.#style.locked) this.#window!.setIgnoreMouseEvents(over !== true, { forward: true });
  };
  readonly #onMove = (event: IpcMainEvent, payload: unknown) => {
    const parsed = point.safeParse(payload);
    if (!this.#mine(event) || !parsed.success || this.#style.locked) return;
    const window = this.#window!, { kind } = parsed.data;
    // The page's own coordinates differ between screens of different scales; the system's do not.
    const { x, y } = this.#options.onScreen ? screen.getCursorScreenPoint() : parsed.data;
    if (kind === 'move' || kind === 'resize') { this.#drag = { kind, x, y, bounds: window.getBounds() }; return; }
    const drag = this.#drag;
    if (!drag) return;
    const { bounds } = drag, right = Math.round(x - drag.x), down = Math.round(y - drag.y);
    const next = drag.kind === 'move' ? { ...bounds, x: bounds.x + right, y: bounds.y + down }
      : { ...bounds, width: Math.max(OVERLAY_SIZE.minWidth, bounds.width + right), height: Math.max(OVERLAY_SIZE.minHeight, bounds.height + down) };
    window.setBounds(next);
    if (kind !== 'end') return;
    this.#drag = null;
    this.#bounds = this.#options.onScreen ? fitBounds(next, this.#areas()) : next;
    if (this.#options.onScreen) window.setBounds(this.#bounds);
    this.#save();
  };

  #close() {
    const window = this.#window;
    this.#window = null;
    this.#ready = false;
    this.#drag = null;
    if (window && !window.isDestroyed()) window.destroy();
  }
  dispose() {
    this.show(null);
    ipcMain.removeListener(C.ready, this.#onReady);
    ipcMain.removeListener(C.press, this.#onPress);
    ipcMain.removeListener(C.move, this.#onMove);
    ipcMain.removeListener(C.hover, this.#onHover);
    if (this.#saving) { clearTimeout(this.#saving); this.#saving = null; void this.#write(); }
  }
}
