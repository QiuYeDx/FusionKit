# FK-PIT-0224 — Normalize colour tags on comparison previews

## Area
Media converter, SDR frame comparison, Electron image decoding

## Triggers
Unmarked SDR source, H.264 or AV1 encode, FFmpeg RGB conversion, PNG cICP/gAMA chunks, browser colour management.

## Symptoms
Two frames at an identical timestamp look different in the split view. The decoded video samples match closely outside Chromium.

## Root cause
FFmpeg can write colour metadata to only one PNG when the encoder tagged the output and the source had no tags. Even with the same YUV conversion matrix, Chromium can interpret one side differently. On a moving 640×360 fixture the mean byte difference of the two downscaled RGBA canvases was 11.57, versus 0.18 after assigning the same profile to both previews.

## Do
- Compare the same moment with the same matrix and a common display profile on the RGB preview copies. Keep the source and saved video colour metadata intact.
- Inspect the images decoded by Chromium as well as direct FFmpeg samples. Check the timestamp, dimensions, PNG tags and a moving test pattern.
- Use separate checks for HDR. The side-by-side SDR viewer excludes HDR.

## Avoid
Changing the encoding preset or relaxing the pixel comparison before checking what the image decoder actually received.

## Validation
Run test/media-converter/compare.test.ts and the opt-in Windows test test/media-converter/size-real.electron.test.ts. Compare the original and balanced output, drag the split, seek and zoom.

## Related files
- electron/main/media-converter/compare.ts
- src/pages/Tools/Media/MediaConverter/CompareDialog.tsx
- test/media-converter/size-real.electron.test.ts
