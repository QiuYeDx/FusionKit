import { contextBridge, ipcRenderer } from 'electron'

/**
 * The bridges of the screen recorder's overlays: the one on which a part of the screen is chosen, and the floating
 * controls. It imports nothing shared, like the other hidden pages' bridges; the main process answers each
 * message only from the window it belongs to.
 */
const REGION = { ready: 'screen-recorder-region:ready', show: 'screen-recorder-region:show', done: 'screen-recorder-region:done' } as const
const CONTROLS = { ready: 'screen-recorder-controls:ready', state: 'screen-recorder-controls:state', press: 'screen-recorder-controls:press' } as const

contextBridge.exposeInMainWorld('screenRegion', {
  onShow: (listener: (options: unknown) => void) => { ipcRenderer.on(REGION.show, (_event, options) => listener(options)) },
  ready: () => ipcRenderer.send(REGION.ready),
  done: (result: unknown) => ipcRenderer.send(REGION.done, result),
})
contextBridge.exposeInMainWorld('screenControls', {
  onState: (listener: (state: unknown) => void) => { ipcRenderer.on(CONTROLS.state, (_event, state) => listener(state)) },
  ready: () => ipcRenderer.send(CONTROLS.ready),
  press: (action: unknown) => ipcRenderer.send(CONTROLS.press, action),
})
