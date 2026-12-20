# FK-PIT-0212 — Verify all files and the final outcome of a companion export

## Area
Media editing / output publication / Electron tests

## Triggers
Compound extensions, subtitles and time maps, grouped exports, separate recording tracks, partial success.

## Symptoms
The standalone subtitle export writes an SRT and reports an error. A test that polls only for the SRT passes despite a missing JSON map. Retrying creates extra numbered files.

## Root cause
The standalone exporter passes map.json to a naming function that accepts a single alphanumeric extension. It discovers that mismatch only after publishing the first file. The video export uses another naming path.

## Do
Plan all names with one collision suffix, stage each file and verify every component before final publication. Test the actual UI path, the final success or failure result, output group membership and contents. Check conflicts on each secondary file and retry after a partial failure.

## Avoid
Using the presence of the first file as a success signal. Broadening the shared extension allowlist to accept arbitrary paths.

## Validation
From both the audio and video tools, load a timed subtitle, use the standalone export and verify both files have the same stem. Repeat when either companion exists, then with no retained lines. Verify the independent video export separately.

## Related files
- electron/main/media-editing/captions.ts
- electron/main/media-converter/engine/output.ts
- test/media-editing/trimmer.electron.test.ts
