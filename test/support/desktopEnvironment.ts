/** Playwright expects string values. An unset variable must be absent from the child, never the text "undefined". */
export function desktopEnvironment(overrides: Record<string, string | undefined> = {}): Record<string, string> {
  const values = { ...process.env, ...overrides, ELECTRON_RUN_AS_NODE: undefined, VITE_DEV_SERVER_URL: '', NODE_ENV: 'test' };
  return Object.fromEntries(Object.entries(values).filter((entry): entry is [string, string] => entry[1] !== undefined));
}
