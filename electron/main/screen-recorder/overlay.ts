import { BrowserWindow, type BrowserWindowConstructorOptions, type IpcMainEvent, type Rectangle } from 'electron';
import { markCaptureWindow } from '../audio-recorder/host';

/** A bare, see-through window over everything else, with one of the pages in `public/`: the region chooser, the floating controls, the outline of the recorded part. */
export function createOverlay(bounds: Rectangle, preloadPath: string, options: BrowserWindowConstructorOptions = {}): BrowserWindow {
  const window = new BrowserWindow({
    ...bounds, show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, enableLargerThanScreen: true, roundedCorners: false, title: 'FusionKit', ...options,
    webPreferences: { preload: preloadPath, partition: 'screen-recorder-region', sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  markCaptureWindow(window);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  return window;
}

export const isFrom = (window: BrowserWindow, event: IpcMainEvent): boolean =>
  !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame;
