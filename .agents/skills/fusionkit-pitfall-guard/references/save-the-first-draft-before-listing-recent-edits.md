# FK-PIT-0222 — Save the first draft before listing recent edits

## Area
Audio and video editors, recent projects and asynchronous previews

## Triggers
Opening several sources quickly, refreshing a popover on mount, delayed draft saves, background thumbnail decoding.

## Symptoms
Opening Recent immediately after the third video sometimes shows two entries. All three draft files exist by the time the app closes. A preview image can also be missing in the list until the next refresh.

## Root cause
A delayed initial save allows both the project effect and the popover to read the old list. Waiting for pending disk writes cannot help until the write has been queued. A slow list query can also overwrite newer UI state.

## Do
- Queue the first save as soon as the editor mounts. Reserve the debounce for later changes such as moving a cursor.
- Apply only the latest list response. Invalidate outstanding reads when an entry is forgotten or marked missing.
- Use the already decoded first frame of the current video while its representative thumbnail is pending. Keep the fallback scoped to that source.

## Avoid
Adding a fixed delay before opening Recent in tests. It hides the period in which the app offers an outdated list.

## Validation
Open three sources in succession. Immediately check the active project, all covers and the first source's edited duration. Move and relink a source, forget another, then reopen the app. Also test a list read issued alongside a pending draft write.

## Related files
- src/pages/Tools/Media/VideoTrimmer/index.tsx
- src/pages/Tools/Media/_shared/RecentEdits.tsx
- electron/main/media-editing/recent.ts
- test/media-editing/recent.electron.test.ts
- test/media-editing/index-and-versions.test.ts
