# FK-PIT-0227 Media conversion / overwrite

## Area
Media converter, long-running jobs and output replacement.

## Triggers
Confirmed replace, same filename, another application saving, file busy, retry, restored queue.

## Symptoms
After an agent shows the files to replace, a different file can occupy one of those names during encoding or a busy wait.

## Root cause
A list of basenames outlives the checked objects. A free name or the user's path choice cannot identify a later occupant.

## Do
Keep the expected object identity, size and modification time in the main process for the lifetime of the plan. Before every move to Trash, including a retry, compare the current file and protect all input files. Fall back to numbered output when evidence is missing or changes.

## Avoid
Persisting permission to replace a future namesake, treating inaccessible identity as a match, or describing a path-based check followed by a system Trash operation as atomic.

## Validation
Use temporary files and a test Trash callback. Cover unchanged files, edits, replacement with same-size content, failed moves followed by a swap and a restored job without an in-memory confirmation.

## Related files
- electron/main/media-converter/agent/service.ts
- electron/main/media-converter/engine/output.ts
- test/media-converter/output.test.ts
