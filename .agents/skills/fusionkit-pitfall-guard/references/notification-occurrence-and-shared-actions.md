# FK-PIT-0208 — Keep notification reads and actions tied to the displayed occurrence

## Area
Frontend / notification center

## Triggers
Delayed read, toast action, undo, same key, closing animation.

## Symptoms
A new error loses its badge as the panel closes. Undo can execute once in each of two places.

## Root cause
A timer reads the live list after the close animation. Each button holds a separate reference to the same callback.

## Do
Capture the visible list at close. Match item identity because a toast can be replaced under the same key within the same millisecond. Consume the action before calling user code and retire the other control. Keep independent actions separate even when their labels match.

## Avoid
Avoid marking the entire live store read after an animation or merging different live actions by message text.

## Validation
Run `pnpm exec vitest run src/utils/toast.test.ts`. Exercise both click orders and replace a notice during the closing delay. The replacement stays unread.

## Related files
- `src/pages/components/notification-center/NotificationCenter.tsx`
- `src/store/useNoticeCenterStore.ts`
- `src/utils/toast.ts`
