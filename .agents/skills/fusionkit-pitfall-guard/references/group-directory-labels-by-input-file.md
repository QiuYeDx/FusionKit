# FK-PIT-0221 — Group directory labels by input file

## Area
Media converter queue and agent handoff

## Triggers
Duplicate file names, short directory hints, multiple tasks for a single source, agent-created jobs.

## Symptoms
Planning another task for a file already waiting in the queue changes its existing row. A long chain of ancestor folders can appear with an arbitrary number even when there is only one physical input path.

## Root cause
Comparing queue item IDs counts jobs. Several independent jobs can legitimately reference the same path.

## Do
- Group paths in the main process before choosing a short label. Fan out the same label to all rows for a given path.
- Display only the shortest distinguishing suffix. If two suffixes are indistinguishable within the allowed depth, keep only the leaf and a number.
- Refresh other affected rows when an actual second path is added or removed.

## Avoid
Exposing additional directories to distinguish jobs on one file or changing the existing user's item when an agent adds another job for it.

## Validation
Exercise a user item followed by multiple agent jobs on the same path, then add another source of the same name in a different folder. Check the queue snapshot and the live rows.

## Related files
- electron/main/media-converter/queue/folder-hints.ts
- test/media-converter/agent.test.ts
- test/media-converter/queue-tools.test.ts
- test/media-converter/media-converter.electron.test.ts
