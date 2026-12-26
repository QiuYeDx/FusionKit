# FK-PIT-0216 — Verify ownership before rolling back media exports

## Area
Media exports and recording history

## Triggers
COPYFILE_EXCL, EPERM, exFAT, late name collision, legacy recording.

## Symptoms
After an unsuccessful export to a volume without hard links, a file created by another program can disappear. Renaming a recording from an old journal may also move a replacement at the original path.

## Root cause
The destination can appear between checking its name and creating it. An error other than EEXIST does not prove the copy created the file. A path in an old recording journal is not an ownership record.

## Do
Use exclusive creation and keep the handle identity for rollback. When a group fails, check each item against its saved identity. Verify a published recording and all selected tracks before changing any names. Recheck both names before unlinking the source of a move. Preserve removal of history entries even for old recordings.

## Avoid
Never unlink a public destination solely because copying failed. Avoid plain rename onto a previously free file name when a hard link is unsupported. File system operations addressed by path can still race a later replacement.

## Validation
During a scheduled regression run, cover denied creation, late collision, successful copy, rollback after a missing companion and a legacy entry with a replacement file. Repeat on a physical volume without hard links when available.

## Related files
- electron/main/fs/publish-exclusive.ts
- electron/main/audio-recorder/service.ts
- test/media-editing/publish.test.ts
- test/audio-recorder/service.test.ts
