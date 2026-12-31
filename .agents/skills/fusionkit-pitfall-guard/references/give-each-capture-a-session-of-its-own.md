# FK-PIT-0231 — Give each capture a session of its own

## Area
System audio capture / hidden windows / floating windows

## Triggers
setDisplayMediaRequestHandler, HostFrameSource, two captures at once, realtime subtitles beside a recording, `-webkit-app-region: drag`, hover toolbar, click-through, `setIgnoreMouseEvents`.

## Symptoms
- Starting a second capture makes the first one's reconnect fail, although both windows exist.
- A toolbar that should appear on hover never does while the pointer is over the draggable part of a frameless window.
- A window that lets clicks through cannot be unlocked with the mouse.

## Root cause
An Electron session has one display-media handler and one set of permission handlers. A second `HostFrameSource` in the same partition replaces those of the first, and they answer only their own window. The system's drag region swallows mouse events before the page sees them.

## Do
- Pass `partition` to `HostFrameSource` for every capture that may run beside another one.
- Move a floating window from pointer events: the page reports the drag, the main process reads `screen.getCursorScreenPoint()` and sets the bounds.
- For click-through use `setIgnoreMouseEvents(true, { forward: true })`, take the pointer back only over the unlock button, and offer a second way to unlock outside of the window.

## Avoid
- Sharing `HOST_PARTITION` between tools.
- `-webkit-app-region: drag` on a surface that also has to react to hovering.

## Validation
```text
pnpm run pretest
FUSIONKIT_REALTIME_E2E=1 pnpm exec vitest run test/realtime-subtitles/realtime-subtitles.electron.test.ts -t "runs beside"
```

## Related files
- electron/main/audio-recorder/host.ts
- electron/main/realtime-subtitles/overlay.ts
- public/realtime-subtitles-overlay.js
