import { contextBridge, ipcRenderer } from 'electron'

/**
 * The bridge of the subtitle window and of its panel. It imports nothing shared, like the bridges of the other hidden pages
 * (FK-PIT-0007); the main process answers only the windows it made. The names are checked against
 * `src/realtime-subtitles/channels.ts` by `test/realtime-subtitles/overlay.test.ts`.
 */
const C = {
  ready: 'realtime-subtitles-overlay:ready',
  view: 'realtime-subtitles-overlay:view',
  press: 'realtime-subtitles-overlay:press',
  move: 'realtime-subtitles-overlay:move',
  hover: 'realtime-subtitles-overlay:hover',
  adjust: 'realtime-subtitles-overlay:adjust',
} as const

contextBridge.exposeInMainWorld('subtitleOverlay', {
  onView: (listener: (view: unknown) => void) => { ipcRenderer.on(C.view, (_event, view) => listener(view)) },
  ready: () => ipcRenderer.send(C.ready),
  press: (action: unknown) => ipcRenderer.send(C.press, action),
  move: (kind: unknown, x: unknown, y: unknown, edge?: unknown) => ipcRenderer.send(C.move, { kind, x, y, edge }),
  hover: (over: unknown) => ipcRenderer.send(C.hover, over),
  adjust: (change: unknown) => ipcRenderer.send(C.adjust, change),
})
