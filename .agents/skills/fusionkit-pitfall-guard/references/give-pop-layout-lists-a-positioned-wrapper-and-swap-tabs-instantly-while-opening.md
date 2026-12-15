# FK-PIT-0203: Give popLayout lists a positioned wrapper, and swap tabs instantly while a panel opens or closes

## Area

Frontend / Motion / tabbed container-transform panels (the title bar notification center and any floating card that has a height-following shell).

## Triggers

notification center, tab switch, Shared Axis, `AnimatePresence mode="popLayout"`, popped child jumps, empty state delayed, clear all, shell height lag, leaving content spills out, `custom`, `instant`.

> The notification center dropped its tabs on 2026-12-14, so only the list/empty swap still uses this there. The tab rules stay valid for any other tabbed panel.

## Symptoms

- When a tab or the list/empty state switched, the leaving child jumped to the top of the card or to a wrong offset instead of sliding out where it was.
- After "clear all" the shell kept its tall height for the whole exit and only then shrank, because `mode="wait"` held the new view back.
- While the panel was still opening or closing, a tab swap played its slide on top of the shell animation, so the content looked like it wobbled.
- Passing `custom` only to the child left the leaving child on the old direction.

## Root cause

- `mode="popLayout"` pulls the leaving child out of flow with `position: absolute`. It is measured against the nearest positioned ancestor; without a `relative` wrapper it lands against some outer box.
- `mode="wait"` delays the entering child by the whole exit, so a shell that follows the content's measured height cannot shrink early.
- `custom` is read by the exiting child from the nearest `AnimatePresence`; a child that is already leaving cannot receive a new `custom` unless it is also passed to `AnimatePresence`.

## Do

- Wrap the `AnimatePresence` in a `relative` element inside the panel that the ResizeObserver measures for shell height; the popped child leaves flow, so the measured height is the new content's at once. Let the shell clip the leaving content with `overflow: hidden`.
- Use `popLayout` for tab switches and for list/empty swaps, so the new content defines the height at once and the shell starts following immediately.
- Pass the same `custom` (`{ dir, shift, instant }`) to both `AnimatePresence` and the child. Set `instant` while the panel is opening or closing so the swap is a plain cut inside the growing shell.
- Fade leaving content with an ease-in-out curve (see FK-PIT-0201) so it is still readable while the shell clips it.
- Rows removed one by one animate `height` between `0` and `auto` with `overflow-hidden`; the footer and the shell follow through the measured height.
- Verify with a per-frame sampler (shell box, view box, row count) for open, switch, switch back, remove one row, close and clear all. A correct clear all starts the shell shrinking on the first sampled frame with no single-frame jump over about 30 px.

## Avoid

- Do not use `mode="wait"` inside a shell whose height follows its content.
- Do not rely on a popped child's position without a `relative` wrapper.
- Do not animate a tab slide while the shell itself is changing size.

## Validation

```text
pnpm run pretest
```

Then drive a throwaway Playwright Electron script under the ignored `test-results/` folder with a `requestAnimationFrame` sampler, as described in FK-PIT-0201.

## Related files

- `src/pages/components/notification-center/NotificationCenter.tsx`
- `src/pages/components/notification-center/NoticesView.tsx`
- [FK-PIT-0201: Mirror capsule content offsets when a container transform collapses](mirror-capsule-content-offsets-when-a-container-transform-collapses.md)
