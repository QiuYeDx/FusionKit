# FK-PIT-0220 — Keep named snapshots out of draft cleanup

## Area
Audio editor, recent edits and saved versions

## Triggers
Forget recent edit, draft companions, source fingerprint, named snapshot, shared caption revision.

## Symptoms
Removing an autosaved edit can silently remove a snapshot the user saved explicitly. Reopening the media then loses both the cuts and the saved subtitle revision.

## Root cause
DraftStore.forget removes every companion whose name starts with the source fingerprint and a dot. A new filename suffix still matches that prefix if a snapshot is placed alongside the draft.

## Do
- Keep named versions and their caption files in a dedicated snapshots directory.
- Restore only a version matching the current source fingerprint and track.
- Remove a caption revision only after deleting its last named reference.
- Check the scope of every cleanup operation when adding another file type.

## Avoid
Relying on distinct filename extensions to separate files with different retention rules.

## Validation
Use the named audio snapshot case in test/media-editing/index-and-versions.test.ts. Create two snapshots referring to the same captions, delete the first, save and forget the draft, then reopen the version store. Verify the second snapshot is still readable and that deleting it releases the caption file.

## Related files
- electron/main/audio-editor/versions.ts
- electron/main/media-editing/drafts.ts
- test/media-editing/index-and-versions.test.ts
