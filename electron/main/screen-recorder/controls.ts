import { ipcMain, Menu, nativeImage, screen, Tray, type BrowserWindow, type Display, type IpcMainEvent, type Rectangle } from 'electron';
import { SCREEN_CONTROLS_CHANNELS as C } from '../../../src/screen-recorder/channels';
import type { ControlTexts, Region, ScreenPhase, ScreenProgress, ScreenSnapshot } from '../../../src/screen-recorder/contract';
import { createOverlay, isFrom } from './overlay';

/**
 * What the user sees of a recording while FusionKit is out of the way: a small bar with the clock and the
 * buttons, a line around the recorded part of a screen, and on macOS an entry in the menu bar.
 *
 * None of it may end up in the recording. Windows leaves a protected window out of every capture. macOS does
 * not any more (ScreenCaptureKit ignores the protection), so there the bar goes only where nothing is
 * recorded, and a whole screen on a Mac with one display gets the menu bar entry alone.
 */
export const CONTROL_ACTIONS = ['pause', 'mute', 'stop'] as const;
export type ControlAction = (typeof CONTROL_ACTIONS)[number];

const GAP = 12;
const HEIGHT = 56;
const inside = (inner: Rectangle, outer: Rectangle) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
const apart = (a: Rectangle, b: Rectangle) => a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height;

/** The recorded part in the coordinates of the desktop. */
export function recordedArea(display: Rectangle, region: Region | null): Rectangle {
  if (!region) return display;
  const x = Math.floor(display.x + region.x * display.width), y = Math.floor(display.y + region.y * display.height);
  return { x, y, width: Math.ceil(display.x + (region.x + region.width) * display.width) - x, height: Math.ceil(display.y + (region.y + region.height) * display.height) - y };
}

/**
 * Where the bar goes: beside the recorded part, else at the bottom of the screen. `areas` are the usable parts of
 * the displays, the recorded one first; `recorded` is null for a window, whose capture shows nothing but itself.
 */
export function placeControls({ recorded, areas, size, excluded }: {
  recorded: Rectangle | null; areas: readonly Rectangle[]; size: { width: number; height: number };
  /** The system leaves the bar out of the capture wherever it is. */
  excluded: boolean;
}): Rectangle | null {
  const [first, ...others] = areas;
  if (!first) return null;
  const at = (x: number, y: number): Rectangle => ({ x: Math.round(x), y: Math.round(y), ...size });
  const bottom = (area: Rectangle) => at(area.x + (area.width - size.width) / 2, area.y + area.height - size.height - GAP * 2);
  const limit = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
  const beside: Rectangle[] = [];
  if (recorded) {
    const x = limit(recorded.x + (recorded.width - size.width) / 2, first.x, first.x + first.width - size.width);
    const y = limit(recorded.y + (recorded.height - size.height) / 2, first.y, first.y + first.height - size.height);
    beside.push(at(x, recorded.y + recorded.height + GAP), at(x, recorded.y - size.height - GAP), at(recorded.x + recorded.width + GAP, y), at(recorded.x - size.width - GAP, y));
  }
  const clear = (candidates: Rectangle[], area: Rectangle) => candidates.find(place => inside(place, area) && (!recorded || apart(place, recorded)));
  return clear([...beside, bottom(first)], first) ?? (excluded ? bottom(first) : others.map(area => clear([bottom(area)], area)).find(Boolean) ?? null);
}

/** `1:05:09` or `05:09`. */
export function controlsClock(milliseconds: number): string {
  const total = Math.max(0, Math.floor(milliseconds / 1000)), pad = (value: number) => String(value).padStart(2, '0');
  const rest = `${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
  return total >= 3600 ? `${Math.floor(total / 3600)}:${rest}` : rest;
}

export interface ControlsRate { fps: number; slow: boolean }
/** Below this the picture stands still, more or less, and a number would only worry. */
const STILL_FPS = 3;
/** What the bar says about the frames of the recording. */
export function controlsRate({ capturedFps, captureSlow, slowedTo }: Pick<ScreenProgress, 'capturedFps' | 'captureSlow' | 'slowedTo'>): ControlsRate | null {
  if (slowedTo !== null) return { fps: slowedTo, slow: true };
  return capturedFps === null || capturedFps < STILL_FPS ? null : { fps: capturedFps, slow: captureSlow };
}

export interface ControlsState { phase: ScreenPhase; clock: string; /** Null: no microphone is recorded. */ muted: boolean | null; texts: ControlTexts; rate: ControlsRate | null }

/** What the menu bar entry offers in a state. */
export function menuEntries({ phase, muted, texts }: ControlsState): { label: string; action: ControlAction }[] {
  if (phase === 'countdown') return [{ label: texts.cancel, action: 'stop' }];
  if (phase !== 'recording' && phase !== 'paused') return [];
  return [{ label: phase === 'paused' ? texts.resume : texts.pause, action: 'pause' },
    ...(muted === null ? [] : [{ label: muted ? texts.unmute : texts.mute, action: 'mute' as const }]), { label: texts.stop, action: 'stop' }];
}

/** A filled dot in a ring, drawn here so that it needs no file. macOS colours it itself. */
function trayImage() {
  const side = 36, pixels = Buffer.alloc(side * side * 4), middle = (side - 1) / 2;
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const distance = Math.hypot(x - middle, y - middle);
    const cover = (edge: number) => Math.min(1, Math.max(0, edge - distance + 0.5));
    pixels[(y * side + x) * 4 + 3] = Math.round(255 * Math.max(cover(7.5), cover(14) - cover(11)));
  }
  const image = nativeImage.createFromBitmap(pixels, { width: side, height: side, scaleFactor: 2 });
  image.setTemplateImage(true);
  return image;
}

export interface ControlsOptions {
  preloadPath: string;
  loadPage: (window: BrowserWindow, page: string) => Promise<void>;
  platform: NodeJS.Platform | string;
  /** False in quiet tests: nothing appears on the developer's screen or in their menu bar. */
  onScreen: boolean;
  press: (action: ControlAction) => void;
  log: (message: string, error?: unknown) => void;
}
/** `display`: the one that is recorded, or for a window the one the user is at. */
export interface ControlsPlan { display: Display; kind: 'screen' | 'window'; region: Region | null; /** Null: the user wants no bar. */ texts: ControlTexts | null }

export class ScreenControls {
  readonly #options: ControlsOptions;
  #plan: ControlsPlan | null = null;
  #open = false;
  #bar: BrowserWindow | null = null;
  #outline: BrowserWindow | null = null;
  #tray: Tray | null = null;
  #state: ControlsState | null = null;
  #menuKey = '';

  constructor(options: ControlsOptions) { this.#options = options; }

  readonly #ready = (event: IpcMainEvent) => { if (this.#bar && isFrom(this.#bar, event)) this.#send(); };
  readonly #press = (event: IpcMainEvent, action: unknown) => {
    if (this.#bar && isFrom(this.#bar, event) && (CONTROL_ACTIONS as readonly unknown[]).includes(action)) this.#options.press(action as ControlAction);
  };

  /** For the recording that is about to start; it appears once the picture is there. */
  prepare(plan: ControlsPlan) { this.#plan = plan; }

  /** Follows the recording: opens with its countdown, closes with its end. */
  follow({ phase, active, countdown }: Pick<ScreenSnapshot, 'phase' | 'active' | 'countdown'>) {
    if (phase === 'idle') { this.close(); return; }
    if (phase === 'starting' || !this.#plan) return;
    const { texts } = this.#plan;
    const muted = active?.microphone == null ? null : active.microphoneMuted;
    if (texts) this.#state = { phase, muted, texts, rate: phase === 'recording' ? this.#state?.rate ?? null : null, clock: phase === 'countdown' ? String(countdown ?? '') : this.#state && this.#state.phase !== 'countdown' ? this.#state.clock : controlsClock(0) };
    // A bar that cannot be shown must never cost the recording.
    try { if (!this.#open) { this.#open = true; this.#show(this.#plan, muted !== null); } } catch (error) { this.#options.log('The floating controls could not be shown.', error); }
    this.#send();
  }

  progress(progress: ScreenProgress) {
    if (!this.#state || this.#state.phase === 'countdown') return;
    const clock = controlsClock(progress.recordedMs), rate = this.#state.phase === 'recording' ? controlsRate(progress) : null;
    if (this.#state.clock === clock && this.#state.rate?.fps === rate?.fps && this.#state.rate?.slow === rate?.slow) return;
    this.#state = { ...this.#state, clock, rate };
    this.#send();
  }

  #show({ display, kind, region, texts }: ControlsPlan, microphone: boolean) {
    const { onScreen, platform, preloadPath } = this.#options;
    const recorded = kind === 'window' ? null : recordedArea(display.bounds, region);
    if (region && recorded) {
      // Its line lies outside of what is recorded.
      this.#outline = this.#window({ x: recorded.x - 5, y: recorded.y - 5, width: recorded.width + 10, height: recorded.height + 10 }, 'screen-recorder-outline.html', {}, preloadPath);
      this.#outline.setIgnoreMouseEvents(true);
    }
    if (!texts) return;
    const areas = [display, ...screen.getAllDisplays().filter(other => other.id !== display.id)].map(entry => entry.workArea);
    const place = placeControls({ recorded, areas, size: { width: microphone ? 236 : 198, height: HEIGHT }, excluded: platform === 'win32' });
    if (place) {
      ipcMain.on(C.ready, this.#ready);
      ipcMain.on(C.press, this.#press);
      this.#bar = this.#window(place, 'screen-recorder-controls.html', { movable: true, acceptFirstMouse: true }, preloadPath);
    }
    if (platform === 'darwin' && onScreen) this.#tray = new Tray(trayImage());
  }

  /** Never takes the focus from what is being recorded. */
  #window(bounds: Rectangle, page: string, options: Electron.BrowserWindowConstructorOptions, preloadPath: string): BrowserWindow {
    const { onScreen, platform, loadPage, log } = this.#options;
    const window = createOverlay(bounds, preloadPath, { focusable: false, ...(platform === 'darwin' ? { type: 'panel' } : {}), ...options });
    window.setContentProtection(true);
    window.webContents.once('did-finish-load', () => {
      if (window.isDestroyed()) return;
      if (onScreen) {
        window.setAlwaysOnTop(true, 'screen-saver');
        if (platform === 'darwin') window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
        window.setBounds(bounds);
      }
      window.showInactive();
    });
    void loadPage(window, page).catch(error => { if (!window.isDestroyed()) log(`The page ${page} could not be shown.`, error); });
    return window;
  }

  #send() {
    const state = this.#state;
    if (!state) return;
    if (this.#bar && !this.#bar.isDestroyed()) this.#bar.webContents.send(C.state, state);
    if (!this.#tray) return;
    this.#tray.setTitle(' ' + state.clock, { fontType: 'monospacedDigit' });
    // Replacing the menu closes it when it is open, so only when it changes.
    const key = `${state.phase} ${state.muted}`;
    if (key === this.#menuKey) return;
    this.#menuKey = key;
    this.#tray.setToolTip(state.phase === 'paused' ? state.texts.paused : state.texts.recording);
    this.#tray.setContextMenu(Menu.buildFromTemplate(menuEntries(state).map(({ label, action }) => ({ label, click: () => this.#options.press(action) }))));
  }

  close() {
    ipcMain.removeListener(C.ready, this.#ready);
    ipcMain.removeListener(C.press, this.#press);
    for (const window of [this.#bar, this.#outline]) if (window && !window.isDestroyed()) window.destroy();
    this.#tray?.destroy();
    this.#bar = this.#outline = this.#tray = this.#state = this.#plan = null;
    this.#menuKey = '';
    this.#open = false;
  }
}
