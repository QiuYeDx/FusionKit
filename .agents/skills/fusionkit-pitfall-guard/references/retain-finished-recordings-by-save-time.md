# FK-PIT-0210 — Retain finished recordings by save time

## Area
Audio recorder / recovery and history

## Triggers
Recover, old recording, full history, missing entry after saving, retention.

## Symptoms
A restored file exists on disk, but its entry disappears before the UI can show the final status or offer playback.

## Root cause
A recording made before the last 30 completed entries becomes the oldest completed entry as soon as recovery succeeds if history uses its capture date.

## Do
Apply retention to completed entries only. Sort and trim by the saved timestamp with a capture-time fallback for older journals. Keep the original capture timestamp and filename. Verify the restored recording stays visible after reopening.

## Avoid
Checking the output file alone misses an immediate history eviction. A limit applied to the whole snapshot can also hide unfinished recordings.

## Validation
Use the recorder stability suite and isolated Electron history test in docs/features/audio-recorder/stability-a4419249.md. Recover the oldest recording with 30 other entries already saved. Expect 30 saved entries, including the recovered one.

## Related files
- electron/main/audio-recorder/service.ts
- electron/main/audio-recorder/store.ts
- test/audio-recorder/recovery.electron.test.ts
