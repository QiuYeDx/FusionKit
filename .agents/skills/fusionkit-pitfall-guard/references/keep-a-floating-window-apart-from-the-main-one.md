# FK-PIT-0232 — Keep a floating window apart from the main one

## Area
macOS window lifecycle / floating windows

## Triggers
showInactive, app.hide, ⌘H, app.isHidden, Dock icon, activate, minimize, BrowserWindow.focus, getWindow, "Object has been destroyed", FUSIONKIT_TEST_WINDOW.

## Symptoms
- After ⌘H the main window comes back by itself within a moment.
- Clicking the Dock icon does not restore a minimized main window.
- After the main window is closed the main process throws `Object has been destroyed` again and again.

## Root cause
Showing any window of a hidden macOS application shows them all. While a floating window is visible macOS does not restore minimized ones, and `BrowserWindow.focus()` does nothing for a window that is not visible. On macOS the application outlives its window, and `win` in `electron/main/index.ts` still holds the destroyed one until every window is gone, so even reading `webContents` throws.

## Do
- When `app.isHidden()`, hide the main window itself before `showInactive()` on the floating one.
- Bring the main window back with `showMainWindow()`: restore, show, then focus, or create it again.
- Treat a destroyed window as none wherever a window outlives it.
- Check these on the real screen with `FUSIONKIT_TEST_WINDOW=inactive`: the quiet mode keeps windows off the screen, and `CGWindowListCopyWindowInfo` tells what is really on it.

## Avoid
- Calling `showInactive()` from a periodic update without asking why the window is hidden.
- Closing and opening a floating window again when what it shows changes hands.

## Validation
```text
pnpm run pretest
FUSIONKIT_REALTIME_E2E=1 pnpm exec vitest run test/realtime-subtitles/realtime-subtitles.electron.test.ts -t "main window"
```

## Related files
- electron/main/index.ts
- electron/main/realtime-subtitles/overlay.ts
- electron/main/realtime-subtitles/index.ts
