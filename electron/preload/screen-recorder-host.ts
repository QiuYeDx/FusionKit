import { contextBridge, ipcRenderer } from 'electron'

/**
 * The bridge of the hidden page that captures the screen. Like `audio-recorder-host.ts` it imports nothing
 * of the application (a sandboxed preload cannot load a shared chunk); the names are checked against
 * `src/screen-recorder/channels.ts` by `test/screen-recorder/bridges.test.ts`.
 */
const C = {
  ready: 'screen-recorder-host:ready', command: 'screen-recorder-host:command', inputs: 'screen-recorder-host:inputs',
  acquired: 'screen-recorder-host:acquired', chunk: 'screen-recorder-host:chunk', progress: 'screen-recorder-host:progress',
  stopped: 'screen-recorder-host:stopped', ended: 'screen-recorder-host:ended', failed: 'screen-recorder-host:failed',
} as const

const send = (channel: string) => (payload?: unknown) => ipcRenderer.send(channel, payload)
contextBridge.exposeInMainWorld('screenHost', {
  onCommand: (listener: (command: unknown) => void) => { ipcRenderer.on(C.command, (_event, command) => listener(command)) },
  ready: send(C.ready), inputs: send(C.inputs), acquired: send(C.acquired), chunk: send(C.chunk),
  progress: send(C.progress), stopped: send(C.stopped), ended: send(C.ended), failed: send(C.failed),
})
