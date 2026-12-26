# FK-PIT-0217 — Inspect transitive FFmpeg libraries in both Windows runtimes

## Area
Windows packaging and third-party notices

## Triggers
BtbN, Chromaprint, FFTW, ffprobe, media component notices.

## Symptoms
A provider-labelled LGPL archive and FFmpeg configure flags omit the licence impact of a library linked through another dependency.

## Root cause
The 2026-06-30 BtbN recipe builds Chromaprint against static FFTW. Both packaged tools carry FFTW version and codelet strings. The provider receipt describes the FFmpeg switches alone. The official 8.1.2 tag also differs from the Windows commit.

## Do
Compare the reviewed recipe with both files in the classic and Studio trees. Keep source offers tied to the actual revision and distinguish upstream signatures from snapshot digests. Record the distribution decision separately from successful build checks.

## Avoid
Do not infer licence clearance from an archive name, a missing configure flag, or the absence of particular binary strings. Preserve the frozen provenance records.

## Validation
Run node scripts/media-tools/audit-windows.mjs in the project root and again with --resources pointing at win-unpacked/resources. Review any change in hashes, recipe, or dependency markers before updating the evidence.

## Related files
- scripts/media-tools/audit-windows.mjs
- docs/features/media-converter/records/i6/licenses.md
- public/licenses/media-tools.md
