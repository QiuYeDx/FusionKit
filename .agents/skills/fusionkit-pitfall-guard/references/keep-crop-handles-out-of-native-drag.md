# FK-PIT-0223 — Keep crop handles out of native drag

## Area
Electron video preview, pointer gestures and drag-and-drop

## Triggers
Pointer capture, free crop, fixed aspect ratios, dragging resize handles, pointer cancellation.

## Symptoms
After shrinking a 9:16 crop from a corner, the bottom handle in free mode moves only one step. The preview and saved edit both contain a short crop. The failure depends on drag distance.

## Root cause
Chromium accepted pointer capture, then started a native drag on the handle. The sequence was pointermove, dragstart, pointercancel and lostpointercapture. The gesture ended at its first intermediate position.

## Do
- Prevent the native gesture when starting a primary left-button crop and focus the crop surface explicitly.
- Disable selection and native dragging locally. Keep the rest of the page available for real file drops.
- Check an actual corner drag, switch to free mode and drag the edge to the original boundary. Check for cancellation and compare the preview, saved frame and video output.

## Avoid
Changing expected dimensions, sending a larger drag delta or retrying a drag until it works. None of these prevents the user from losing the gesture.

## Validation
Run test/media-editing/look.electron.test.ts with FUSIONKIT_TRIM_E2E=1 on a fresh test build. Verify undo/redo and the full-height crop, then confirm the rotated output and both named parts.

## Related files
- src/pages/Tools/Media/VideoTrimmer/Stage.tsx
- test/media-editing/look.electron.test.ts
