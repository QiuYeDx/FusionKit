# FK-PIT-0219 — Verify the finished media file against its sharing limit

## Area
Media converter and exact video exports

## Triggers
Target bytes, MP4, FFmpeg `-fs`, an early stop, an oversized result, bitrate correction, trial samples.

## Symptoms
A short output can fit the requested size while missing the end of the recording. A completed output can also exceed the target even when the estimated video bitrate fits.

## Root cause
The encoder controls an average rate. Audio, container overhead and frame complexity affect the final byte count. FFmpeg can exit after reaching a byte cap, and a truncated file can still have a readable header.

## Do
- Derive the video rate from the final duration and dimensions. Budget for the retained audio and muxing overhead.
- Give the writer a separate safety cap. Compare the actual completed bytes to the user's limit before publication and verify streams, duration and frame timing.
- If a correction is possible, read the original source again and use a fresh private output. Limit the correction to one and respect cancellation.
- Use a separate lifetime for samples. Discard the sample if its duration is incomplete or its source has changed.

## Avoid
Publishing a capped prefix, presenting a short sample as proof of the full size, or allowing a per-file target to leak into unrelated jobs.

## Validation
Cover a file at the requested byte limit, one oversized attempt followed by success, two oversized attempts, a short readable sample and cancellation. Verify that only a complete result can appear in the destination.

## Related files
- src/media-converter/size-target.ts
- electron/main/media-converter/engine/executor.ts
- electron/main/media-converter/trial.ts
- electron/main/media-editing/video.ts
- test/media-converter/executor.test.ts
- test/media-converter/trial.test.ts
- test/media-editing/export-plan.test.ts
