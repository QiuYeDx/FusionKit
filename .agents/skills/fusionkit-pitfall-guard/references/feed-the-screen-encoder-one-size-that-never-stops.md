# FK-PIT-0229 — Feed the screen encoder one size that never stops

## Area
Screen recorder / MediaRecorder / Electron capture

## Triggers
MediaRecorder MP4, getDisplayMedia, still screen, resized window, 5K display, `onstop` never fires, empty capture after a crash, quiet overlay test.

## Symptoms
- A recording of a still screen writes nothing until it stops, and a crash loses all of it. Its picture track is shorter than its sound.
- Chromium warns that the avc1 codec description must not change after a captured window was resized.
- A 5120×2880 picture never finishes: `stop()` is called and no `stop` event comes.
- A recording keeps its sound but loses most of its picture when the computer is busy, at any size, without an error.
- An overlay test draws a frame nobody asked for.

## Root cause
Screen capture delivers a frame only when something changes, and at the size the window has at that moment. H.264 in MP4 needs one even size within the encoder's limit. In quiet tests a window that calls `setBounds` with the display's bounds returns to the developer's screen, where the real mouse sends it events.

`MediaRecorder` queues every frame it is given and drops what is still queued when it stops.

## Do
- Measure how far the encoder is from the MP4 fragments, hand over fewer frames while it is behind, and pause before stopping so that it finishes (`public/screen-recorder-pace.js`).
- Compare the length of the picture with that of the file after saving.
- Reproduce overload by encoding several 4K pictures at once; one alone may pass or fail by chance.
- Pass every frame through one canvas size taken from the first frame, and repeat the last frame every 500 ms (`public/screen-recorder-host.js`).
- Set `videoKeyFrameIntervalDuration`: the MP4 writer hands out data at key frames.
- Cap the picture at 3840×2160 and give `stop()` a deadline that keeps what is already written.
- Ask for the picture and the system sound in two requests, so that one can be opened again without the other.
- Rewrite the finished file with `ffmpeg -c copy -movflags +faststart`; the fragments carry no length or index.

## Avoid
- Judging the length by the file or its sound; look at the video stream.
- Judging the recorder by a moving test picture alone.
- Reading a passing synthetic test as proof that macOS or Windows delivers a real screen.
- Calling `desktopCapturer.getSources` on macOS before the permission is there: it makes the system ask.

## Validation
```text
pnpm exec vitest run test/screen-recorder
pnpm run pretest
FUSIONKIT_SCREEN_E2E=1 pnpm exec vitest run test/screen-recorder/screen-recorder.electron.test.ts
```

## Related files
- public/screen-recorder-host.js
- public/screen-recorder-pace.js
- electron/main/screen-recorder/host.ts
- electron/main/screen-recorder/region.ts
- docs/features/screen-recorder/design.md
