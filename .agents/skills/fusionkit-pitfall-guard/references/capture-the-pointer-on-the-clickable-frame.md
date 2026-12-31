# FK-PIT-0234 — Capture the pointer on the clickable frame

## Area
Screen recorder / Electron overlay input

## Triggers
setPointerCapture, dragging, dblclick, region selection

## Symptoms
Moving or resizing a region works. Enter and the Start button work. Double-clicking inside the frame leaves the picker open.

## Root cause
The body captured every pointerdown, including a press inside the movable frame. Chromium targeted the resulting clicks at the body, so the double-click handler checking for a frame target missed them.

## Do
Capture a move on the clickable frame itself. Keep drawing and handle drags separate so a resize cannot confirm the frame.

## Avoid
Testing only with dispatchEvent or a direct call to the confirmation handler. Neither exercises pointer capture.

## Validation
After pnpm run pretest, set FUSIONKIT_SCREEN_E2E=1 and run the screen recorder Electron test filtered to "selects and adjusts". Exercise a mouse double-click on the frame and verify that the recorder enters the recording phase.

## Related files
- public/screen-recorder-region.js
- test/screen-recorder/screen-recorder.electron.test.ts
