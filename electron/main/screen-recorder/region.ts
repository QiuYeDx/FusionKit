import { ipcMain, type BrowserWindow, type Display, type IpcMainEvent, type Rectangle } from 'electron';
import { z } from 'zod';
import { SCREEN_REGION_CHANNELS as C } from '../../../src/screen-recorder/channels';
import { regionSchema, type Region } from '../../../src/screen-recorder/contract';
import { createOverlay, isFrom } from './overlay';

const chosenSchema = z.object({ region: regionSchema, start: z.boolean() }).strict();
export type ChosenRegion = z.infer<typeof chosenSchema>;

/**
 * What was chosen on the overlay as a part of the display. They are the same unless the system placed the
 * overlay elsewhere than asked (macOS may keep a window below its menu bar).
 */
export function regionOnDisplay(chosen: Region, overlay: Rectangle, display: Rectangle): Region | null {
  const left = Math.max(0, (overlay.x + chosen.x * overlay.width - display.x) / display.width);
  const top = Math.max(0, (overlay.y + chosen.y * overlay.height - display.y) / display.height);
  const right = Math.min(1, (overlay.x + (chosen.x + chosen.width) * overlay.width - display.x) / display.width);
  const bottom = Math.min(1, (overlay.y + (chosen.y + chosen.height) * overlay.height - display.y) / display.height);
  return right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : null;
}

/** The other way round: a frame from last time as a part of the overlay; null when nothing of it is left. */
export const regionOnOverlay = (region: Region, overlay: Rectangle, display: Rectangle): Region | null => regionOnDisplay(region, display, overlay);

export interface RegionOptions {
  display: Display;
  preloadPath: string;
  loadPage: (window: BrowserWindow) => Promise<void>;
  /** False in quiet tests: the overlay stays off the developer's screen, where the real mouse would draw on it. */
  onScreen: boolean;
  /** The frame to begin with. */
  initial: Region | null;
  /** No separate "use this area" action when launched by the global shortcut. */
  texts: { hint: string; confirm: string | null; start: string; cancel: string };
}

/** Covers the display with the overlay and resolves with the chosen part, or null when the user left it. */
export async function pickRegion({ display, preloadPath, loadPage, onScreen, initial, texts }: RegionOptions): Promise<ChosenRegion | null> {
  const window = createOverlay(display.bounds, preloadPath);
  const mine = (event: IpcMainEvent) => isFrom(window, event);
  let ready: ((event: IpcMainEvent) => void) | undefined, done: ((event: IpcMainEvent, payload: unknown) => void) | undefined;
  try {
    return await new Promise<ChosenRegion | null>((resolve, reject) => {
      ready = event => {
        if (!mine(event)) return;
        if (onScreen) {
          window.setAlwaysOnTop(true, 'screen-saver');
          // Only above the menu bar's level does macOS let a window cover it.
          window.setBounds(display.bounds);
        }
        // After the window has its place: the frame is told in parts of it.
        const start = initial && onScreen ? regionOnOverlay(initial, window.getContentBounds(), display.bounds) : initial;
        window.webContents.send(C.show, { ...texts, initial: start, density: display.scaleFactor });
        window.show();
        window.focus();
      };
      done = (event, payload) => {
        if (!mine(event)) return;
        const parsed = chosenSchema.safeParse(payload);
        const region = !parsed.success ? null : onScreen ? regionOnDisplay(parsed.data.region, window.getContentBounds(), display.bounds) : parsed.data.region;
        resolve(region && { region, start: parsed.data!.start });
      };
      ipcMain.on(C.ready, ready);
      ipcMain.on(C.done, done);
      window.once('closed', () => resolve(null));
      window.webContents.once('render-process-gone', () => resolve(null));
      loadPage(window).catch(reject);
    });
  } finally {
    if (ready) ipcMain.removeListener(C.ready, ready);
    if (done) ipcMain.removeListener(C.done, done);
    if (!window.isDestroyed()) window.destroy();
  }
}
