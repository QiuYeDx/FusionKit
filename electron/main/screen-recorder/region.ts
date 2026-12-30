import { BrowserWindow, ipcMain, type Display, type IpcMainEvent, type Rectangle } from 'electron';
import { SCREEN_REGION_CHANNELS as C } from '../../../src/screen-recorder/channels';
import { regionSchema, type Region } from '../../../src/screen-recorder/contract';
import { markCaptureWindow } from '../audio-recorder/host';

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

export interface RegionOptions {
  display: Display;
  preloadPath: string;
  loadPage: (window: BrowserWindow) => Promise<void>;
  /** False in quiet tests: the overlay stays off the developer's screen, where the real mouse would draw on it. */
  onScreen: boolean;
  texts: { hint: string; confirm: string; cancel: string };
}

/** Covers the display with the overlay and resolves with the chosen part, or null when the user left it. */
export async function pickRegion({ display, preloadPath, loadPage, onScreen, texts }: RegionOptions): Promise<Region | null> {
  const window = new BrowserWindow({
    ...display.bounds, show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, enableLargerThanScreen: true, roundedCorners: false, title: 'FusionKit',
    webPreferences: { preload: preloadPath, partition: 'screen-recorder-region', sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  markCaptureWindow(window);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  const mine = (event: IpcMainEvent) => !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame;
  let ready: ((event: IpcMainEvent) => void) | undefined, done: ((event: IpcMainEvent, payload: unknown) => void) | undefined;
  try {
    return await new Promise<Region | null>((resolve, reject) => {
      ready = event => {
        if (!mine(event)) return;
        window.webContents.send(C.show, { ...texts, density: display.scaleFactor });
        if (onScreen) {
          window.setAlwaysOnTop(true, 'screen-saver');
          // Only above the menu bar's level does macOS let a window cover it.
          window.setBounds(display.bounds);
        }
        window.show();
        window.focus();
      };
      done = (event, payload) => {
        if (!mine(event)) return;
        const parsed = regionSchema.safeParse(payload);
        resolve(!parsed.success ? null : onScreen ? regionOnDisplay(parsed.data, window.getContentBounds(), display.bounds) : parsed.data);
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
