# FK-PIT-0206: Show global UI only for what the user can act on, and read the theme from the app's store

## Area

Frontend / global prompts, toasts, notification center.

## Triggers

floating warning button, "unavailable" badge on every page, 输出恢复不可用, overwrite recovery, missing native addon in a source checkout, toast description unreadable in dark mode, `next-themes`, `useTheme`.

## Symptoms

- Running from source, every page showed an amber floating button whose dialog only said that a component was unavailable.
- With a light system and the dark app theme, the description of every toast was dark grey on black.

## Root cause

- The prompt treated "the recovery component did not load" like "a file waits for recovery". `build/local-subtitle-resources` is not in Git, so a source checkout never has the addon. Nothing was wrong with any file and there was nothing to click.
- `next-themes` has no provider in this app, so `useTheme()` returns its default and Sonner followed the system theme. The app's theme is in `src/store/useThemeStore.ts`.

## Do

- Say that a capability is missing beside the control that needs it (the transcriber's "overwrite" option does), and log the reason in the main process.
- For work that waits for the user: one toast with an action, and a row in the notification center (`PendingView.tsx`) that stays until the work is done.
- Use `useThemeStore` for the theme.

## Avoid

- No new fixed-position buttons outside the title bar, navigation, agent and theme controls.
- No dialog that opens by itself at launch.
- No internal terms (recovery code, pending cleanup) in user-facing text.

## Validation

```text
pnpm run pretest
pnpm exec vitest run test/overwrite-recovery.electron.test.ts src/components/local-subtitle
```

## Related files

- `src/components/local-subtitle/LocalSubtitleOverwriteRecoveryPrompt.tsx`, `src/components/local-subtitle/overwrite-recovery-view.ts`
- `src/pages/components/notification-center/PendingView.tsx`
- `src/components/ui/sonner.tsx`
