import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const toolsRoot = fileURLToPath(new URL("../..", import.meta.url));
const settingRoot = fileURLToPath(new URL("../../../Setting", import.meta.url));

/** Repository-style relative path, independent of the host path separator. */
function relativePath(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join("/");
}

function collectTsxSources(directory: string): Array<[string, string]> {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) return collectTsxSources(absolutePath);
    if (!entry.name.endsWith(".tsx")) return [];
    return [[absolutePath, readFileSync(absolutePath, "utf8")]];
  });
}

describe("segmented control consumers", () => {
  it("routes tool configuration radio groups through the shared wrapper", () => {
    const wrapperSource = readFileSync(
      path.join(toolsRoot, "_shared/ui/ToolRadioButtonGroup.tsx"),
      "utf8",
    );
    expect(wrapperSource).toContain('from "@/components/qiuye-ui/segmented-control"');
    expect(wrapperSource).toContain('size="sm"');

    const legacySelectedButtons = collectTsxSources(toolsRoot).filter(
      ([, source]) =>
        /variant=\{[\s\S]{0,180}\?\s*["']default["']\s*:\s*["']outline["']/.test(
          source,
        ),
    );
    // Mute and solo are independent on/off toggles (`aria-pressed`), not one choice out of several.
    const toggles = ["Media/AudioEditor/StemMixer.tsx"];
    expect(legacySelectedButtons.map(([file]) => relativePath(toolsRoot, file))).toEqual(toggles);
    for (const [file, source] of legacySelectedButtons) {
      expect(source, file).toContain("aria-pressed={stem.muted}");
      expect(source, file).toContain("aria-pressed={solo}");
    }
  });

  it("uses SegmentedControl for settings-page radio groups", () => {
    const expectedConsumers = [
      "components/ExternalAgentPermissions.tsx",
      "components/GeneralConfig.tsx",
      "components/ModelProfileDialog.tsx",
      "components/ProxyConfig.tsx",
    ];

    const consumers = collectTsxSources(settingRoot)
      .filter(([, source]) => source.includes("<SegmentedControl"))
      .map(([file]) => relativePath(settingRoot, file))
      .sort();
    expect(consumers).toEqual(expectedConsumers);

    for (const [file, source] of collectTsxSources(settingRoot)) {
      expect(source, relativePath(settingRoot, file)).not.toMatch(
        /variant=\{[\s\S]{0,180}\?\s*["']default["']\s*:\s*["']outline["']/,
      );
    }
  });
});
