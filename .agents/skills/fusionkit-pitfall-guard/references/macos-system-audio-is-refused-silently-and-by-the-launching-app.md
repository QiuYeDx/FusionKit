# FK-PIT-0205: macOS refuses system audio silently, and judges the app that launched Electron

## Area

Electron / macOS / system audio capture (the audio recorder, `getDisplayMedia` with `audio: 'loopback'`).

## Triggers

recorder silent on macOS, system audio, loopback, `getDisplayMedia`, track ended, `readyState` ended, all zeros, TCC, `NSAudioCaptureUsageDescription`, responsible process, works in Finder but not from the terminal, Playwright, `permission_denied`.

## Symptoms

- `getDisplayMedia` resolves with an audio track, the AudioContext runs, and every sample is zero.
- `track.readyState` is already `ended` when the promise resolves, and no `ended` event ever fires.
- The same build records normally when it is opened like an app.

## Root cause

- Without the system audio permission macOS gives Chromium no error to pass on; the page only gets a track that is over before it begins.
- The permission belongs to the responsible process. An Electron binary started from a terminal, an agent or Playwright is judged by that parent app, which usually has no usage description, so macOS refuses without asking.
- Electron's typings still say loopback is Windows only. On Electron 41 (Chromium 146) it works on macOS 14.2 and later without any feature switch.

## Do

- Check `track.readyState === 'ended'` right after `getDisplayMedia` and report it as a refused permission (`public/audio-recorder-host.js`, `electron/main/audio-recorder/host.ts`).
- Keep `NSAudioCaptureUsageDescription` in `mac.extendInfo` of both electron-builder configs.
- Allow minutes, not seconds, for the first start: the system dialog is open meanwhile.
- To record real sound in development, start the app through LaunchServices, and attach Playwright over CDP if needed:

```sh
open -n -a "$PWD/node_modules/electron/dist/Electron.app" --args "$PWD" --remote-debugging-port=9377
```

- Encode with `/usr/bin/afconvert`: the bundled macOS ffmpeg has only the `pcm_s16le` encoder.

## Avoid

- Do not read silence from a Playwright-launched app as "macOS is not supported".
- Do not wait for the track's `ended` event to notice the refusal.
- Do not rely on `restrictOwnAudio` on macOS: it is accepted there and has no effect. FusionKit mutes its own windows instead (`electron/main/audio-recorder/app-mute.ts`).
- Do not check whether FusionKit's own sound is recorded with `FUSIONKIT_TEST_WINDOW=quiet`: that mode adds `mute-audio`, so nothing is recorded whatever the setting. Always include a run with the setting off, which must record it.
- Do not end an instance started with `open` by SIGTERM: it stays running. `NSRunningApplication.terminate` (the same as ⌘Q) quits it at once.

## Validation

```text
pnpm exec vitest run test/audio-recorder
pnpm run pretest
FUSIONKIT_RECORDER_E2E=1 pnpm exec vitest run test/audio-recorder/audio-recorder.electron.test.ts
```

The Electron test uses a synthetic tone. For the real path, start the app with the command above, play something and check that the saved file is not silent.

## Related files

- `public/audio-recorder-host.js`
- `electron/main/audio-recorder/host.ts`, `electron/main/audio-recorder/mac-encoder.ts`
- `docs/features/audio-recorder/design.md` (appendix C)
