import { contextBridge, ipcRenderer } from 'electron'

/**
 * The bridge of the hidden capture window (design §5.1): six calls and nothing else. It is a
 * separate preload from the application's, so the capture page never sees the public bridges, and
 * the application never sees these channels (FK-PIT-0007).
 *
 * It imports nothing of the application: a sandboxed preload cannot load a shared chunk, and this
 * bundle is built next to the application's. The names below are checked against
 * `src/audio-recorder/channels.ts` by `test/audio-recorder/host-preload.test.ts`.
 */
const C = {
  inputs: 'audio-recorder-host:inputs',
  ready: 'audio-recorder-host:ready',
  command: 'audio-recorder-host:command',
  started: 'audio-recorder-host:started',
  pcm: 'audio-recorder-host:pcm',
  ended: 'audio-recorder-host:ended',
  failed: 'audio-recorder-host:failed',
} as const

type Gate = { epoch: number; paused: boolean }
type Command = (Gate & { type: 'gate' }) | (Gate & { type: 'start'; restrictOwnAudio: boolean; synthetic: boolean; inputId?: string; dual?: boolean }) | { type: 'stop' } | { type: 'list'; synthetic: boolean }

contextBridge.exposeInMainWorld('recorderHost', {
  ready: () => ipcRenderer.send(C.ready),
  inputs: (devices: { id: string; label: string }[]) => ipcRenderer.send(C.inputs, devices),
  onCommand: (listener: (command: Command) => void) => {
    ipcRenderer.on(C.command, (_event, command: Command) => listener(command))
  },
  started: (format: { sampleRate: number; channels: number; originSampleRate?: number | null; originChannels?: number | null; inputId?: string; inputLabel?: string }) =>
    ipcRenderer.send(C.started, {
      sampleRate: format.sampleRate, channels: format.channels,
      inputId: format.inputId, inputLabel: format.inputLabel,
      originSampleRate: format.originSampleRate ?? null, originChannels: format.originChannels ?? null,
    }),
  pcm: (block: { epoch: number; system: ArrayBuffer; input?: ArrayBuffer; sequence?: number; missing?: number }) => ipcRenderer.send(C.pcm, block),
  ended: (reason: string) => ipcRenderer.send(C.ended, { reason }),
  failed: (message: string) => ipcRenderer.send(C.failed, { message: String(message).slice(0, 500) }),
})
