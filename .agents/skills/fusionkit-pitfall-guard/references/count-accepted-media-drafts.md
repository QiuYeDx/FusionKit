# FK-PIT-0218 — Count accepted drafts when handing media to Subtitle Studio

## Area
Media exports and Subtitle Studio transcription drafts

## Triggers
Batch exports, matched paths, draft capacity, duplicate source keys, failed probes, stale track selections.

## Symptoms
A handoff of 21 files fails at the path limit. A smaller request can report more additions than the user sees. After removing later drafts and filling the list again, a retained track selection can lose its probe.

## Root cause
The path request limit, the number of files matched, and the available draft slots measure different things. Probes for discarded and committed drafts can also occupy the bounded per-owner cache.

## Do
- Keep each page within both the path limit and current free slots. Count outcomes by the original output positions after probing and draft deduplication.
- Recheck the export identity and every requested file on continuation. Pending or failed positions are the only retry candidates.
- Retire the exact owner's discarded probe. After successful admission, task-owned track selections remain available independently.

## Avoid
Inferring admissions from scan totals, expanding a substituted directory, revoking an already retained token, or removing probes needed to retry a failed submission.

## Validation
Check 20 and 21 inputs, ten drafts plus 120 exports, and removal from the end of a full list followed by continuation. Verify duplicates, missing files and interruption. Confirm a retained track can be submitted and a previously admitted task still has its selection.

## Related files
- src/media-editing/transcription-transfer.ts
- src/services/subtitle-studio/transcription-controller.ts
- electron/main/subtitle-studio/transcription/runtime.ts
- test/media-editing/transcription-transfer.test.ts
- test/subtitle-studio/transcription-controller.test.ts
- [Task-owned selections](promote-draft-selection-proofs-into-task-authority.md)
