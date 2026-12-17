import { mkdir, mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * A temporary folder whose content may be renamed. macOS keeps os.tmpdir() under /var, one of the
 * system trees the rename tools refuse, so these tests work inside the (ignored) node_modules there.
 */
export async function renameableRoot(prefix: string): Promise<string> {
  const parent = process.platform === "win32" ? os.tmpdir() : path.join(process.cwd(), "node_modules", ".cache", "fusionkit-tests");
  await mkdir(parent, { recursive: true });
  return mkdtemp(path.join(parent, prefix));
}
