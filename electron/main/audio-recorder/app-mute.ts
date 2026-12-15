import { app, BrowserWindow, type WebContents } from 'electron';
import { isCaptureWindow } from './host';

/**
 * Keeps this application's own sound out of a macOS recording, where the capture cannot leave it
 * out (design appendix C): its windows play nothing while it is recorded. Windows opened meanwhile
 * are muted too, and only what was muted here is given its sound back.
 */
export class AppMute {
  readonly #muted = new Set<WebContents>();
  #on = false;
  // The capture window is announced before it is known as one; host.ts gives it its sound back right after.
  readonly #onCreated = (_event: unknown, window: BrowserWindow) => { if (this.#on) this.#mute(window); };

  constructor() {
    app.on('browser-window-created', this.#onCreated);
  }

  set(on: boolean): void {
    if (on === this.#on) return;
    this.#on = on;
    if (on) {
      for (const window of BrowserWindow.getAllWindows()) if (!isCaptureWindow(window)) this.#mute(window);
      return;
    }
    for (const contents of this.#muted) if (!contents.isDestroyed()) contents.setAudioMuted(false);
    this.#muted.clear();
  }

  dispose(): void {
    app.removeListener('browser-window-created', this.#onCreated);
    this.set(false);
  }

  #mute(window: BrowserWindow) {
    const contents = window.webContents;
    if (contents.isDestroyed() || contents.isAudioMuted()) return;
    contents.setAudioMuted(true);
    this.#muted.add(contents);
    contents.once('destroyed', () => this.#muted.delete(contents));
  }
}
