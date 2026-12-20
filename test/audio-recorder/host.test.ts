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

it('ignores stale, untagged and paused blocks across double toggles and a paused restart', async () => {
  const messages: { type: string; epoch: number; paused: boolean }[] = [];
  let sender!: { sender: BrowserWindow['webContents']; senderFrame: BrowserWindow['webContents']['mainFrame'] };
  const host = new HostFrameSource({
    preloadPath: 'test', synthetic: true,
    loadPage: async win => {
      sender = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
      win.webContents.send = (_channel, message) => {
        messages.push(message);
        if (message.type === 'start') ipcMain.emit(channels.started, sender, { sampleRate: 48000, channels: 2 });
      };
      ipcMain.emit(channels.ready, sender);
    },
  });
  const listener = vi.fn();
  host.setBlockListener(listener);
  const send = (epoch?: number) => ipcMain.emit(channels.pcm, sender, { epoch, sequence: 0, system: new ArrayBuffer(8) });
  try {
    await host.start({ excludeOwnAudio: true });
    send(messages[0].epoch);
    host.setPaused(true);
    send(messages.at(-1)!.epoch);
    host.setPaused(false);
    host.setPaused(true);
    await host.start({ excludeOwnAudio: true, paused: true });
    expect(messages.at(-1)).toMatchObject({ type: 'start', paused: true });
    send(messages.at(-1)!.epoch);
    host.setPaused(false);
    for (const previous of messages.slice(0, -1)) send(previous.epoch);
    send();
    expect(listener).toHaveBeenCalledTimes(1);
    send(messages.at(-1)!.epoch);
    expect(listener).toHaveBeenCalledTimes(2);
  } finally { await host.stop(); }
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

it.each([
  ['NotAllowedError', 'input_denied'], ['OverconstrainedError', 'input_missing'],
  ['NotFoundError', 'input_missing'], ['NotReadableError', 'input_busy'], ['UnknownError', 'input_failed'],
])('maps %s from the input window to %s and releases it', async (name, code) => {
  let window!: BrowserWindow;
  const host = new HostFrameSource({
    preloadPath: 'test',
    loadPage: async win => {
      window = win;
      const sender = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
      win.webContents.send = (_channel, message) => {
        if (message.type === 'start') ipcMain.emit(channels.failed, sender, { message: name + ': unavailable' });
      };
      ipcMain.emit(channels.ready, sender);
    },
  });
  await expect(host.start({ inputId: 'usb', excludeOwnAudio: false })).rejects.toMatchObject({ code });
  expect(window.isDestroyed()).toBe(true);
});

it('rejects a host opening a different endpoint and ignores a response from another frame', async () => {
  const host = new HostFrameSource({
    preloadPath: 'test',
    loadPage: async win => {
      const sender = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
      win.webContents.send = (_channel, message) => {
        if (message.type !== 'start') return;
        const payload = { sampleRate: 48000, channels: 2, inputLabel: 'Mic', inputId: 'usb' };
        ipcMain.emit(channels.started, { ...sender, senderFrame: {} }, payload);
        ipcMain.emit(channels.started, sender, { ...payload, inputId: 'other' });
      };
      ipcMain.emit(channels.ready, sender);
    },
  });
  await expect(host.start({ inputId: 'usb', excludeOwnAudio: false })).rejects.toMatchObject({ code: 'input_missing' });
});
