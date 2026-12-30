import { contextBridge, ipcRenderer } from 'electron'

/** The bridge of the overlay on which a part of the screen is chosen. It imports nothing shared, like the other hidden pages' bridges. */
const C = { ready: 'screen-recorder-region:ready', show: 'screen-recorder-region:show', done: 'screen-recorder-region:done' } as const

contextBridge.exposeInMainWorld('screenRegion', {
  onShow: (listener: (options: unknown) => void) => { ipcRenderer.on(C.show, (_event, options) => listener(options)) },
  ready: () => ipcRenderer.send(C.ready),
  done: (region: unknown) => ipcRenderer.send(C.done, region),
})
