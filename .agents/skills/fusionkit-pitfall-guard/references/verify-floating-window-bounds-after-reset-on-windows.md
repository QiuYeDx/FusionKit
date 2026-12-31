# FK-PIT-0233 — Verify floating window bounds after a reset on Windows

## Area
Electron / Windows / floating windows / desktop QA

## Triggers
Frameless non-resizable subtitle window, quiet mode, off-screen placement, setSize, setBounds, reset after changing font size or line count.

## Symptoms
After selecting a larger subtitle style and pressing reset, the controls showed their original values while the test window retained the expanded height. Measuring just the saved settings missed the mismatch.

## Root cause
The ordinary path sent a complete rectangle to Electron. The quiet path used only setSize to preserve the hidden coordinates. In the Windows run, the two paths produced different final bounds on the non-resizable window.

## Do
- Set the complete rectangle on both paths. When testing off-screen, retain the current x and y from getBounds and replace only width and height.
- Read the actual window dimensions before resizing, after expanding, and again after resetting.
- Check line bounds in the rendered window during replacement as well as after transitions settle.

## Avoid
- Moving a quiet window onto the desktop to make a test pass.
- Treating the saved font size, a CSS variable or a mock resize call as proof that the native surface resized.

## Validation
Run the realtime Electron suite on Windows with an isolated profile and the local fake service. The “is set up on the desktop” case asserts the original dimensions after reset. The late-translation case verifies that visible text fits.

## Related files
- electron/main/realtime-subtitles/overlay.ts
- public/realtime-subtitles-overlay.js
- test/realtime-subtitles/realtime-subtitles.electron.test.ts
