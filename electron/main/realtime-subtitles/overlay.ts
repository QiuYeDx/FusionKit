import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { app, BrowserWindow, ipcMain, screen, type IpcMainEvent, type Rectangle } from 'electron';
import { z } from 'zod';
import { REALTIME_OVERLAY_CHANNELS as C } from '../../../src/realtime-subtitles/channels';
import { DEFAULT_OVERLAY, DISPLAY_MODES, OVERLAY_FONT, OVERLAY_PLACES, overlayStyleSchema, type DisplayMode, type OverlayPlace, type OverlayStyle, type OverlayTexts, type RealtimePhase } from '../../../src/realtime-subtitles/contract';
import type { CueUnit } from '../../../src/realtime-subtitles/cues';
import { speakerLabel, speakerPalette } from '../../../src/realtime-subtitles/speakers';
import { markCaptureWindow } from '../audio-recorder/host';
import { fitBounds, growBounds, nearestArea, panelPlace, placeBounds, RESIZE_EDGES, resizeBounds, scaleHeight, snapBounds, type ResizeEdge } from './geometry';

/**
 * The subtitles on the desktop (design §9): a see-through window over the others that never takes the focus, and a
 * panel beside it to set how it looks. They get text and how to show it, nothing else, and may only ask for what is
 * on their buttons. Neither belongs to the main window, so both stay when that one is minimized or closed.
 */
export const OVERLAY_ACTIONS = ['pause', 'stop', 'hide', 'lock', 'larger', 'smaller', 'adjust', 'open'] as const;
export type OverlayAction = (typeof OVERLAY_ACTIONS)[number];
export interface OverlayView { phase: RealtimePhase; microphone?: boolean; preview: boolean; standby: boolean; display: DisplayMode; texts: OverlayTexts; style: OverlayStyle; adjusting: boolean; units: CueUnit[] }
type Shown = Omit<OverlayView, 'style' | 'adjusting'>;

const rectangle = z.object({ x: z.number().int(), y: z.number().int(), width: z.number().int().positive(), height: z.number().int().positive() });
const fileSchema = z.object({ version: z.literal(1), style: z.record(z.string(), z.unknown()).catch({}), bounds: rectangle.nullable().catch(null) });
/** What was saved, each value alone: one that an older or newer version wrote differently does not take the others with it. */
export function savedStyle(value: Record<string, unknown>): Partial<OverlayStyle> {
  return Object.fromEntries(Object.entries(overlayStyleSchema.shape).filter(([key, schema]) => schema.safeParse(value[key]).success).map(([key]) => [key, value[key]]));
}
const PANEL_WIDTH = 332;

export interface OverlayOptions {
  file: string;
  preloadPath: string;
  loadPage: (window: BrowserWindow) => Promise<void>;
  platform: NodeJS.Platform | string;
  /** False in quiet tests: the window stays where the test mode puts it, off the developer's screen. */
  onScreen: boolean;
  loadPanel: (window: BrowserWindow) => Promise<void>;
  press: (action: 'pause' | 'stop' | 'open') => void;
  onDisplay: (display: DisplayMode) => void;
  /** The style was changed, here or by the window's own buttons. */
  onStyle: () => void;
  /** The user hid the window by its button. */
  onHidden: () => void;
  /** macOS hid the application with all its windows; the others are to stay hidden when the subtitles come back. */
  hideOthers: () => void;
  log: (message: string, error?: unknown) => void;
}

const point = z.object({ kind: z.enum(['move', 'resize', 'drag', 'end']), x: z.number(), y: z.number(), edge: z.enum(RESIZE_EDGES).optional() });
const adjustSchema = z.union([
  z.object({ style: overlayStyleSchema.omit({ visible: true, locked: true }).partial().strict() }).strict(),
  z.object({ display: z.enum(DISPLAY_MODES) }).strict(), z.object({ place: z.enum(OVERLAY_PLACES) }).strict(),
  z.object({ reset: z.literal(true) }).strict(), z.object({ close: z.literal(true) }).strict(), z.object({ settled: z.literal(true) }).strict(),
  /** How high the panel's page is. */
  z.object({ height: z.number().int().min(100).max(2000) }).strict(),
]);

export class SubtitleOverlay {
  readonly #options: OverlayOptions;
  #style: OverlayStyle = { ...DEFAULT_OVERLAY };
  #bounds: Rectangle | null = null;
  #window: BrowserWindow | null = null;
  #ready = false;
  #panel: BrowserWindow | null = null;
  #panelReady = false;
  #view: Shown | null = null;
  #drag: { edge: ResizeEdge | null; x: number; y: number; bounds: Rectangle } | null = null;
  /** The height the text asks for, while the user has not set another by hand. */
  #wanted: number | null = null;
  #raised = 0;
  #saving: ReturnType<typeof setTimeout> | null = null;

  constructor(options: OverlayOptions) {
    this.#options = options;
    ipcMain.on(C.ready, this.#onReady);
    ipcMain.on(C.press, this.#onPress);
    ipcMain.on(C.move, this.#onMove);
    ipcMain.on(C.hover, this.#onHover);
    ipcMain.on(C.adjust, this.#onAdjust);
  }

  get style(): OverlayStyle { return { ...this.#style }; }

  async load(): Promise<void> {
    try {
      const parsed = fileSchema.safeParse(JSON.parse(await readFile(this.#options.file, 'utf8')));
      if (!parsed.success) return;
      // Locked would leave a first-time user of the day without a way to see why the window ignores them.
      this.#style = { ...this.#style, ...savedStyle(parsed.data.style), visible: true, locked: false };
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

  /** `held`: a slider of the panel is in the user's hand, so the panel stays under it. */
  setStyle(change: Partial<OverlayStyle>, held = false) {
    const before = this.#style;
    this.#style = { ...before, ...change };
    if ((['fontSize', 'sourceSize', 'sentences'] as const).some(key => before[key] !== this.#style[key])) this.#moveTo((bounds, area) => {
      this.#wanted = scaleHeight(this.#wanted ?? bounds.height, before, this.#style);
      return growBounds(bounds, area, this.#wanted);
    }, held);
    // Locked or hidden, there is nothing to set up any more.
    if (this.#style.locked || !this.#style.visible) this.#closePanel();
    this.#save();
    this.#apply();
    this.#options.onStyle();
  }
  /** Back to where it began, on the screen the user is at. */
  reset() {
    this.#bounds = null;
    this.#wanted = null;
    this.#style = { ...DEFAULT_OVERLAY };
    this.#save();
    if (this.#window && !this.#window.isDestroyed()) this.#place(this.#window);
    this.#placePanel();
    this.#apply();
    this.#options.onStyle();
  }

  /** Changes where the window is, or what is remembered of it while it is not open. */
  #moveTo(change: (bounds: Rectangle, area: Rectangle) => Rectangle, held = false) {
    const areas = this.#areas(), now = this.#live(this.#window)?.getBounds() ?? fitBounds(this.#bounds, areas);
    const next = change(now, nearestArea(now, areas).area);
    this.#bounds = next;
    this.#save();
    const window = this.#live(this.#window);
    if (window) this.#position(window, next);
    if (!held) this.#placePanel();
  }
  #live(window: BrowserWindow | null) { return window && !window.isDestroyed() ? window : null; }

  /** Opens the panel; with the keyboard in it when the user comes from the application's own window. */
  adjust(keyboard: boolean) {
    this.setStyle({ visible: true, locked: false });
    const open = this.#live(this.#panel);
    if (open) { if (keyboard && this.#panelReady) open.show(); return; }
    if (!this.#view) return;
    const panel = this.#create({ width: PANEL_WIDTH, height: 480, focusable: true });
    this.#panel = panel;
    this.#panelReady = false;
    panel.once('closed', () => { if (this.#panel === panel) { this.#panel = null; this.#send(); } });
    panel.webContents.once('did-finish-load', () => {
      if (this.#panel !== panel || panel.isDestroyed()) return;
      this.#raise(panel);
      this.#send();
      if (keyboard) panel.webContents.focus();
    });
    this.#panelKeyboard = keyboard;
    void this.#options.loadPanel(panel).catch(error => { if (!panel.isDestroyed()) this.#options.log('The panel of the subtitle window could not be loaded.', error); });
  }
  #panelKeyboard = false;
  #closePanel() {
    const panel = this.#live(this.#panel);
    this.#panel = null;
    this.#panelReady = false;
    panel?.destroy();
  }
  #placePanel(height?: number) {
    const panel = this.#live(this.#panel), window = this.#live(this.#window);
    if (!panel || !window) return;
    const { area } = nearestArea(window.getBounds(), this.#areas()), size = { width: PANEL_WIDTH, height: Math.min(height ?? panel.getBounds().height, area.height) };
    if (this.#options.onScreen) panel.setBounds({ ...panelPlace(window.getBounds(), size, area), ...size });
    else panel.setBounds({ ...panel.getBounds(), ...size });
  }

  /** What the session shows now; null closes the window. */
  show(view: Shown | null) {
    this.#view = view;
    if (!view) { this.#close(); return; }
    this.#apply();
  }

  #apply() {
    try {
      if (!this.#view) return;
      if (!this.#style.visible) { this.#window?.hide(); this.#send(); return; }
      if (!this.#window || this.#window.isDestroyed()) this.#open();
      else if (this.#ready && !this.#window.isVisible()) this.#appear(this.#window);
      this.#window!.setIgnoreMouseEvents(this.#style.locked, { forward: true });
      this.#send();
    } catch (error) { this.#options.log('The subtitle window could not be shown.', error); }
  }

  /** Hidden with the whole application (⌘H), the subtitles alone come back: showing one window would bring them all. */
  #appear(window: BrowserWindow) {
    if (this.#options.platform === 'darwin' && app.isHidden()) this.#options.hideOthers();
    window.showInactive();
  }
  #raise(window: BrowserWindow) {
    if (!this.#options.onScreen) return;
    window.setAlwaysOnTop(true, 'screen-saver');
    if (this.#options.platform === 'darwin') window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  }

  #areas(): Rectangle[] {
    const here = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    return [here, ...screen.getAllDisplays().filter(display => display.id !== here.id)].map(display => display.workArea);
  }
  #position(window: BrowserWindow, bounds: Rectangle) {
    // Even off-screen, use setBounds like production. On Windows setSize alone can keep an
    // earlier minimum height on a non-resizable transparent window.
    if (this.#options.onScreen) window.setBounds(bounds);
    else window.setBounds({ ...window.getBounds(), width: bounds.width, height: bounds.height });
  }

  #place(window: BrowserWindow) {
    const bounds = fitBounds(this.#bounds, this.#areas());
    this.#position(window, bounds);
  }

  #create(options: Electron.BrowserWindowConstructorOptions) {
    const { platform, preloadPath } = this.#options;
    const window = new BrowserWindow({
      show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, roundedCorners: false, acceptFirstMouse: true, title: 'FusionKit', ...(platform === 'darwin' ? { type: 'panel' } : {}), ...options,
      webPreferences: { preload: preloadPath, partition: 'realtime-subtitles-overlay', sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
    });
    markCaptureWindow(window);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    return window;
  }
  #open() {
    const { loadPage, log } = this.#options;
    const window = this.#create({ ...fitBounds(this.#bounds, this.#areas()), focusable: false });
    this.#window = window;
    this.#ready = false;
    window.once('closed', () => { if (this.#window === window) this.#window = null; });
    // Also while nothing new is said, as in a pause.
    window.on('hide', () => { setTimeout(() => { if (this.#window === window && !window.isDestroyed()) this.#apply(); }, 50); });
    window.webContents.once('did-finish-load', () => {
      if (window.isDestroyed() || this.#window !== window) return;
      this.#raise(window);
      this.#place(window);
      this.#ready = true;
      if (this.#style.visible) window.showInactive();
      this.#send();
    });
    void loadPage(window).catch(error => { if (!window.isDestroyed()) log('The subtitle page could not be loaded.', error); });
  }

  #send() {
    if (!this.#view) return;
    const window = this.#ready ? this.#live(this.#window) : null, panel = this.#live(this.#panel);
    const units = this.#view.units.map(unit => {
      const label = speakerLabel(unit);
      return label ? { ...unit, badge: { label, ...speakerPalette(unit) } } : unit;
    });
    const view: OverlayView = { ...this.#view, units, style: this.#style, adjusting: !!panel };
    window?.webContents.send(C.view, view);
    panel?.webContents.send(C.view, view);
    // Windows lets the last window that asked lie on top, such as a borderless game.
    if (window && this.#options.platform === 'win32' && this.#options.onScreen && window.isVisible() && !panel && Date.now() - this.#raised > 2000) { this.#raised = Date.now(); window.moveTop(); }
  }
  #from(event: IpcMainEvent, window: BrowserWindow | null) {
    return !!window && !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame;
  }
  #mine(event: IpcMainEvent) { return this.#from(event, this.#window); }

  readonly #onReady = (event: IpcMainEvent) => { if (this.#mine(event) || this.#from(event, this.#panel)) this.#send(); };
  readonly #onPress = (event: IpcMainEvent, action: unknown) => {
    if (!this.#mine(event) || !(OVERLAY_ACTIONS as readonly unknown[]).includes(action)) return;
    const { fontSize, locked } = this.#style;
    if (action === 'larger' || action === 'smaller') this.setStyle({ fontSize: Math.min(OVERLAY_FONT.max, Math.max(OVERLAY_FONT.min, fontSize + (action === 'larger' ? OVERLAY_FONT.step : -OVERLAY_FONT.step))) });
    else if (action === 'lock') this.setStyle({ locked: !locked });
    else if (action === 'hide') this.#options.onHidden();
    else if (action === 'adjust') { if (this.#panel) { this.#closePanel(); this.#send(); } else this.adjust(false); }
    else this.#options.press(action as 'pause' | 'stop' | 'open');
  };
  readonly #onAdjust = (event: IpcMainEvent, payload: unknown) => {
    const parsed = adjustSchema.safeParse(payload);
    if (!this.#from(event, this.#panel) || !parsed.success) return;
    const change = parsed.data;
    if ('style' in change) this.setStyle(change.style, true);
    else if ('settled' in change) this.#placePanel();
    else if ('display' in change) this.#options.onDisplay(change.display);
    else if ('place' in change) this.#moveTo((bounds, area) => placeBounds(bounds, area, change.place as OverlayPlace));
    else if ('reset' in change) this.reset();
    else if ('close' in change) { this.#closePanel(); this.#send(); }
    else {
      // Shown once it is known how high it is.
      this.#placePanel(change.height);
      if (this.#panelReady) return;
      this.#panelReady = true;
      if (this.#panelKeyboard) this.#panel!.show(); else this.#panel!.showInactive();
    }
  };
  /** While locked, the pointer is let through everywhere but over the small lock. */
  readonly #onHover = (event: IpcMainEvent, over: unknown) => {
    if (this.#mine(event) && this.#style.locked) this.#window!.setIgnoreMouseEvents(over !== true, { forward: true });
  };
  readonly #onMove = (event: IpcMainEvent, payload: unknown) => {
    const parsed = point.safeParse(payload);
    if (!this.#mine(event) || !parsed.success || this.#style.locked) return;
    const window = this.#window!, { kind, edge } = parsed.data;
    // The page's own coordinates differ between screens of different scales; the system's do not.
    const { x, y } = this.#options.onScreen ? screen.getCursorScreenPoint() : parsed.data;
    if (kind === 'move' || kind === 'resize') { this.#drag = { edge: kind === 'move' ? null : edge ?? 'se', x, y, bounds: window.getBounds() }; return; }
    const drag = this.#drag;
    if (!drag) return;
    const { bounds } = drag, right = Math.round(x - drag.x), down = Math.round(y - drag.y), { onScreen } = this.#options;
    let next = drag.edge ? resizeBounds(bounds, drag.edge, right, down) : { ...bounds, x: bounds.x + right, y: bounds.y + down };
    if (!drag.edge && onScreen) next = snapBounds(next, screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) }).workArea);
    window.setBounds(next);
    if (kind !== 'end') return;
    this.#drag = null;
    if (drag.edge) this.#wanted = null;
    this.#bounds = onScreen ? fitBounds(next, this.#areas()) : next;
    if (onScreen) window.setBounds(this.#bounds);
    this.#placePanel();
    this.#save();
  };

  #close() {
    this.#closePanel();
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
    ipcMain.removeListener(C.adjust, this.#onAdjust);
    if (this.#saving) { clearTimeout(this.#saving); this.#saving = null; void this.#write(); }
  }
}
