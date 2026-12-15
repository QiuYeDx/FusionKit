# FK-PIT-0204: Make title bar panels their own no-drag region

## Area

Frontend / Electron frameless window / title bar (`AppTitleBar`, the notification center panel, any popover that grows out of the 40 px drag bar).

## Triggers

button does nothing, click has no effect, tabs cannot be clicked, panel in the title bar, `app-region-drag`, `app-region-no-drag`, `-webkit-app-region`, WM_NCHITTEST, HTCAPTION, window drags instead of clicking, works in Playwright but not for the user.

> The notification center dropped its tabs on 2026-12-14. Its header (Clear, close) and the agent card now sit in the same 40 px strip, so the rule still applies.

## Symptoms

- The tabs of the notification center did nothing when the user clicked them. The close button and the capsule worked, and everything below the title bar (rows, footer buttons) worked.
- Playwright `click()` on the same tabs always worked, and so did the Electron tests.

## Root cause

- `AppTitleBar` is a 40 px high `app-region-drag` strip. The panel starts inside it (the tabs sit at y 14 to 50 px).
- Chromium builds the no-drag region from each styled element's own border box, not from its overflowing descendants. The anchor with `app-region-no-drag` was only as big as the closed capsule (28 px high, about 60 to 150 px wide) and the panel is absolutely positioned and much bigger. Only the part of the panel over the anchor accepted clicks; the rest (the whole left tab) belonged to the drag region, and the OS answers the mouse there with the window caption.
- Playwright and CDP mouse events never go through the OS hit test, so they cannot see this.

## Do

- Put `app-region-no-drag` on the element that actually changes size (the shell that grows from the capsule), not only on its anchor. Chromium follows the shell's animated width and height.
- Check the cause in a test: the shell's computed `-webkit-app-region` is `no-drag` and its rect covers the panel's rect once grown (`test/external-agent-activity.electron.test.ts`).
- To see what a real mouse would hit, ask Windows. In a scratch script, send `WM_NCHITTEST` (0x84) to the window handle (`BrowserWindow.getNativeWindowHandle()`) with the element's centre in screen pixels: `1` is HTCLIENT (the page gets the click), `2` is HTCAPTION (the title bar swallows it). Get the pixel position with `ClientToScreen` on the window handle and scale by client width divided by `window.innerWidth`; `screen.dipToScreenPoint` is wrong for the off-screen quiet test window.

## Avoid

- Do not conclude "it clicks fine" from Playwright for anything that overlaps `AppTitleBar`.
- Do not rely on a no-drag anchor that is smaller than the panel it holds.

## Validation

```text
pnpm run pretest
pnpm exec vitest run test/external-agent-activity.electron.test.ts
```

Then run the WM_NCHITTEST probe on the header buttons (Clear, close), the agent card and a row: every result must be `1`.

## Related files

- `src/pages/components/AppTitleBar.tsx`
- `src/pages/components/notification-center/NotificationCenter.tsx`
- `src/App.css` (`.app-region-drag`, `.app-region-no-drag`)
- `src/pages/HomeAgent/SessionSidebar.tsx` (its shell is `app-region-no-drag` itself)
