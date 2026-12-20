# FK-PIT-0209 — Verify the isolated Electron instance before testing abrupt exits

## Area
Electron / Windows / recorder crash recovery

## Triggers
Playwright ElectronApplication.process(), synthetic recording, hard exit, relaunch, orphaned window.

## Symptoms
Playwright reports a different PID from the Electron main process. Terminating a launcher alone can leave the app recording and the profile locked.

## Root cause
On Windows the Playwright child may be the Node launcher. Its child runs Electron.

## Do
Launch with a unique test profile and a synthetic source. Verify the unpackaged app, profile, test mode and process relationship inside the launched instance. Restrict the simulated exit to that instance. Wait for it to exit before opening its profile again. Compare the recovered data with the actual spool length.

## Avoid
Never select a process by executable name, touch the normal user profile or interrupt a running developer instance. An orderly shutdown exercises a different path from a hard exit.

## Validation
Run the opt-in test documented in docs/features/audio-recorder/stability-a4419249.md. Check that no test process remains.

## Related files
- test/audio-recorder/recovery.electron.test.ts
- test/media-converter/helpers/media-ui.ts
