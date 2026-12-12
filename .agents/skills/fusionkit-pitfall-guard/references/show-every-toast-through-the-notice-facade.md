# FK-PIT-0202: Show every toast through the notice facade

## Area

Frontend / notifications (the title bar notification center, `src/utils/toast.ts`, `src/store/useNoticeCenterStore.ts`).

## Triggers

notification center, missing notice, toast not in the list, `import { toast } from "sonner"`, new toast, unread badge, duplicate notices, `x2`, loading toast, `toast.dismiss`.

## Symptoms

- A message appears as a sonner toast but never shows up in the notification center, so the bell has no unread dot for it.
- The same message (for example a copy confirmation) fills the list with identical rows.
- A loading toast that later becomes a success toast leaves a stale "loading" row, or the id update makes two rows.

## Root cause

- The center records what the app says by wrapping sonner. A file that imports `toast` straight from `sonner` skips the wrapper, so its messages are not recorded.
- Without a stable key, every call is a new entry. Explicit toast ids and automatic ids need different keys, and ids from an earlier launch collide with new ones.

## Do

- Import `toast` (and `showToast`) from `@/utils/toast`. Only `src/utils/toast.ts` and `src/components/ui/sonner.tsx` (the `Toaster`) may import `sonner`. `src/utils/toast.test.ts` fails when another file does.
- Keep the facade's option shape identical to sonner's (`ToastOptions = ExternalToast & { inbox?, source? }`) so call sites only change their import.
- Pass `inbox: false` for transient prompts that are not news (for example the "press Escape again" hint). Loading toasts are progress and stay out of the center.
- Pass `source: "external-agent"` for notices that belong to the agent view's context.
- Keys: `id:${id}` for explicit toast ids, `auto:${launchId}:${id}` otherwise. Identical notices of the same kind and source within 60 s fold into one row with `x{count}` instead of piling up.
- Plain-text titles only; keep rich nodes out of the persisted list. Actions (for example Undo) live in memory and expire with the toast, so never persist them.
- Test with the sonner module mocked and `localStorage` stubbed, using fake timers for the fold window.

## Avoid

- Do not import `toast` from `sonner` in a feature file, even for a one-off message.
- Do not suppress the sonner toast while the center is open: a loading toast replaced by id would then never be replaced.
- Do not record OS system notifications (`showSystemNotification`) here; they are a separate channel.

## Validation

```text
pnpm exec vitest run src/utils/toast.test.ts src/agent/external/activity-store.test.ts
```

In Electron, open the Help page (`#/help?section=cannot_open`), press the copy button, and check that the bell shows an unread count and that a second press within a minute raises `x2` on the same row.

## Related files

- `src/utils/toast.ts`, `src/utils/toast.test.ts`
- `src/store/useNoticeCenterStore.ts`
- `src/pages/components/notification-center/NoticesView.tsx`
