# FK-PIT-0214 — Compare audio window edges with continuous decode

## Area
Audio editor / FFmpeg

## Triggers
MP3, AAC, windowed decode, resampling, preview, audible seams, correct duration.

## Symptoms
A continuous tone briefly disappears at preview or export boundaries even though the file has the expected length.

## Root cause
Seeking directly to the first requested sample can deprive the decoder of prior compressed frames. Resampling a window starting at an arbitrary input frame can also change the output phase.

## Do
Warm the decoder at an earlier whole second and trim after resampling using integer output sample offsets. Reuse aligned decoded windows across playback and export. Compare both sides of joins against a continuous decode of the same encoded file.

## Avoid
Duration, output existence and a PCM-only fixture cannot establish that a compressed source is continuous. An uncompressed oscillator is also a poor sample-exact baseline for a lossy encoder.

## Validation
Run test/audio-editor/continuity.test.ts with FUSIONKIT_TRIM_E2E=1 on Windows. Cover MP3, AAC and WAV with a synthetic continuous tone. Check near-silence length, maximum sample difference, fractional cuts and the actual preview bridge.

## Related files
- electron/main/audio-editor/render.ts
- test/audio-editor/continuity.test.ts
- test/audio-editor/editor.electron.test.ts
