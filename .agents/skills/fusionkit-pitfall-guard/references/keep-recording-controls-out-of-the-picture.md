# FK-PIT-0230 — Keep recording controls out of the picture

## Area
Screen recorder / overlay windows / macOS and Windows capture

## Triggers
setContentProtection, ScreenCaptureKit, NSWindowSharingNone, WDA_EXCLUDEFROMCAPTURE, floating controls, region outline, empty `display_id`.

## Symptoms
- A protected overlay is missing from a Windows recording but shows up in one made on macOS.
- A click on the floating bar takes the focus from the program that is being recorded.
- A recording cannot start because the display of the chosen screen is unknown.

## Root cause
`setContentProtection(true)` removes a window from every capture on Windows. ScreenCaptureKit, which newer macOS capture uses, ignores it. `desktopCapturer` may leave `display_id` empty, so a lookup by display can fail for a source that records well.

## Do
- On macOS decide by position: beside the region, on another display, or only a menu bar entry (`placeControls`).
- Draw a region's outline outside of the region.
- Create the bar with `focusable: false`, `acceptFirstMouse: true`, and on macOS `type: 'panel'`; show it with `showInactive()`.
- Fall back to the display at the cursor when only the place of the controls depends on it.

## Avoid
- Trusting content protection on macOS.
- Letting a failure of the controls end or prevent a recording.

## Validation
```text
pnpm exec vitest run test/screen-recorder/contract.test.ts
```
That a real recording is free of them must be checked on each system (docs/features/screen-recorder/design.md §8).

## Related files
- electron/main/screen-recorder/controls.ts
- electron/main/screen-recorder/overlay.ts
