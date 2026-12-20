# FK-PIT-0215 — Preserve AAC priming at timeline zero

## Area
Media editing / timestamp alignment

## Triggers
AAC, leading silence, MP4, delayed audio, negative packet timestamps, FFmpeg input seek.

## Symptoms
The duration is correct but a short AAC tone starts about 9 ms late when decoding from the beginning.

## Root cause
An explicit input seek to zero can skip the negative-timestamp priming packet. The same source opened at its natural beginning includes the decoder history.

## Do
Omit the input seek at zero. For video sources align output to the first picture and account for stream start and end separately. Compare decoded samples near the beginning and at the tail.

## Avoid
Increasing the short-read tolerance or trimming the beginning until the audio is audible. A genuine stream delay belongs on the video timeline.

## Validation
Run test/media-editing/timing.test.ts with FUSIONKIT_TRIM_E2E=1. The 48 kHz short AAC fixture first exceeded the amplitude threshold at sample 451 with an explicit zero seek and sample 1 after omitting it. Also exercise early, delayed and multiple tracks.

## Related files
- electron/main/audio-editor/render.ts
- electron/main/media-editing/timing.ts
- test/media-editing/timing.test.ts
