import { expect, it, vi } from 'vitest';
import { ipcMain, type BrowserWindow } from 'electron';
import { RECORDER_HOST_CHANNELS as channels } from '../../src/audio-recorder/channels';
import { HostFrameSource } from '../../electron/main/audio-recorder/host';

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  const ipcMain = new EventEmitter();
  class Window extends EventEmitter {
    closed = false;
    isDestroyed() { return this.closed; }
    destroy() { this.closed = true; this.emit('closed'); }
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: {}, setWindowOpenHandler: vi.fn(), setAudioMuted: vi.fn(),
      send: (_channel: string, message: { type: string }) => {
        if (message.type === 'start') ipcMain.emit('audio-recorder-host:started',
          { sender: this.webContents, senderFrame: this.webContents.mainFrame }, { sampleRate: 48000, channels: 2 });
      },
    });
  }
  const session = { fromPartition: () => ({
    setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), setDisplayMediaRequestHandler: vi.fn(),
  }) };
  return { BrowserWindow: Window, ipcMain, session };
});

it.each(['resolve', 'reject'])('a delayed page load from an old recording cannot close or start the new host (%s)', async result => {
  let finish!: () => void;
  const previous = new Promise<void>((resolve, reject) => {
    finish = result === 'resolve' ? resolve : () => reject(new Error('old load cancelled'));
  });
  const windows: BrowserWindow[] = [];
  const host = new HostFrameSource({
    preloadPath: 'test', synthetic: true,
    loadPage: async win => {
      windows.push(win);
      if (windows.length === 1) return previous;
      ipcMain.emit(channels.ready, { sender: win.webContents, senderFrame: win.webContents.mainFrame });
    },
  });
  try {
    const old = host.start({ excludeOwnAudio: true });
    await host.stop();
    await host.start({ excludeOwnAudio: true });
    finish();
    await expect(old).rejects.toThrow();
    expect(windows[1].isDestroyed()).toBe(false);
  } finally { await host.stop(); }
});
