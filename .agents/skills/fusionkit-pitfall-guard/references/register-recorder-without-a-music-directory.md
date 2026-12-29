# FK-PIT-0225 — Register the recorder without a Music directory

## Area
Audio recorder, Windows special folders, packaged startup and IPC

## Triggers
First launch, empty USERPROFILE, a missing or redirected Music folder, an existing custom output directory.

## Symptoms
The packaged app opens and converts files normally. Opening Recorder fails with no handler registered for audio-recorder:get-snapshot. Syncing recorder preferences also fails.

## Root cause
Electron app.getPath('music') can throw when the OS cannot resolve the mapped folder. Evaluating that default while constructing the recorder prevented the IPC and stored preferences from being initialized. A developer account with an existing Music folder hides the problem.

## Do
- Use the OS music path when it is valid. If unavailable, derive a default under the user's Music folder, with no filesystem changes at startup.
- Load the user's saved choice independently of the availability of the default folder. Leave directory creation and any output errors to the save flow.
- Verify the packaged executable with an isolated profile and a separate empty USERPROFILE. Confirm the executable, user data root and idle state before interacting with the app.

## Avoid
Pre-creating the Music directory in every fixture, swallowing registration errors without testing the handler, or starting a real audio stream to test startup. A packaged executable ignores the synthetic recording environment switch.

## Validation
Run the default-directory checks in test/audio-recorder/platform.test.ts and the empty-profile case in test/audio-recorder/audio-recorder.electron.test.ts. Exercise choosing, restarting and resetting. Check the unpacked app once with the folder absent and once with the folder present.

## Related files
- electron/main/audio-recorder/settings.ts
- electron/main/audio-recorder/index.ts
- test/audio-recorder/platform.test.ts
- test/audio-recorder/audio-recorder.electron.test.ts
