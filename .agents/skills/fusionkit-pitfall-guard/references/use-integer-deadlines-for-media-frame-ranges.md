# FK-PIT-0211 — Use integer deadlines for media frame ranges

## Area
Electron / local media runtime

## Triggers
VFR, nonintegral milliseconds, frame-accurate cuts, partial audio export, boundedPositiveInteger.

## Symptoms
An export can fail before FFmpeg starts, even when the same ranges preview correctly. Whole-second clips and short tests pass.

## Root cause
The runtime checks that timeoutMs is a positive safe integer within its policy. Computing it directly from presentation ticks or sample counts can leave a fractional value. A minimum timeout hides this in short fixtures.

## Do
Round the derived timeout up to integer milliseconds and cap it at the runtime limit. Keep media timing in its original ticks.

## Avoid
Rounding the actual edit boundary to fix a process deadline. Testing only clips shorter than the minimum timeout.

## Validation
Run test/media-editing/video.test.ts with FUSIONKIT_TRIM_E2E=1. The retained ranges last 6.866667 seconds and exercise a fractional computed timeout. Verify all 166 frames and the join timestamp.

## Related files
- electron/main/media-editing/video.ts
- electron/main/audio-editor/render.ts
- electron/main/subtitle-studio/transcription/native/media-process.ts
