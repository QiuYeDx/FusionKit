import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const toolsRoot = fileURLToPath(new URL("../..", import.meta.url));

function read(relativePath: string): string {
  return readFileSync(path.join(toolsRoot, relativePath), "utf8");
}

function collectCheckboxConsumers(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) return collectCheckboxConsumers(absolutePath);
    if (!entry.name.endsWith(".tsx")) return [];
    return readFileSync(absolutePath, "utf8").includes("<Checkbox")
      ? [path.relative(toolsRoot, absolutePath).split(path.sep).join("/")]
      : [];
  });
}

describe("tool boolean controls", () => {
  it("uses the shared switch row for boolean configuration", () => {
    const expectedCounts = new Map([
      ["Rename/NameTranslator/components/SidePanels.tsx", 1],
      ["Subtitle/SubtitleConverter/index.tsx", 1],
      ["Subtitle/SubtitleTranslator/index.tsx", 5],
    ]);

    for (const [relativePath, expectedCount] of expectedCounts) {
      expect(read(relativePath).match(/<ToolSwitchRow/g)).toHaveLength(
        expectedCount,
      );
    }
  });

  it("keeps checkboxes for selections and explicit staged confirmations", () => {
    expect(collectCheckboxConsumers(toolsRoot).sort()).toEqual([
      // Which of the pauses that were found get shortened.
      "Media/AudioEditor/PausePanel.tsx",
      // Which original tracks go to the trash, and whether a recovery keeps them: staged in the confirmation.
      "Media/AudioRecorder/RecordingsList.tsx",
      // Select a queue item, the visible rows, or the tracks to extract from one item.
      "Media/MediaConverter/MediaQueueRow.tsx",
      "Media/MediaConverter/QueueTools.tsx",
      "Media/MediaConverter/TrackPicker.tsx",
      // Selects the lines to keep.
      "Media/VideoTrimmer/CaptionPanel.tsx",
      // Confirms the real bounds of a keyframe copy before it can be exported.
      "Media/VideoTrimmer/ExportPanel.tsx",
      // Select the saved ranges to include in this export.
      "Media/VideoTrimmer/Favorites.tsx",
      // Name translator rows select which entries are renamed.
      "Rename/NameTranslator/components/EntryRow.tsx",
      "Subtitle/LocalSubtitleTranscriber/index.tsx",
      // Studio stages export choices before a separate confirmation and selects
      // AI revisions to apply, documents, trial cues and recoverable documents.
      // The consistency check selects the groups to unify and their staged
      // options (correct the source, keep the wording) before one confirmation.
      "Subtitle/SubtitleStudio/StudioConsistencyCheck.tsx",
      "Subtitle/SubtitleStudio/StudioCueRecognize.tsx",
      "Subtitle/SubtitleStudio/StudioCueRevision.tsx",
      // Re-recognition selects the results to apply, like AI revisions; splitting
      // stages whether the translation is split too before the Split confirmation.
      "Subtitle/SubtitleStudio/StudioCueSplit.tsx",
      "Subtitle/SubtitleStudio/StudioExport.tsx",
      "Subtitle/SubtitleStudio/StudioKnowledgeTrial.tsx",
      "Subtitle/SubtitleStudio/StudioLibrary.tsx",
      "Subtitle/SubtitleStudio/StudioMaterialsFields.tsx",
      "Subtitle/SubtitleStudio/StudioRecovery.tsx",
      "Subtitle/SubtitleTranslator/components/RecoveryDialog.tsx",
      // Shared selection-card variant; boolean settings still default to Switch.
      "_shared/ui/ToolSwitchRow.tsx",
    ]);

    expect(read("Subtitle/LocalSubtitleTranscriber/index.tsx")).toContain(
      "preferences.outputFormats.includes(format)",
    );
    expect(
      read("Subtitle/SubtitleTranslator/components/RecoveryDialog.tsx"),
    ).toContain("isSelected");
    expect(read("Media/MediaConverter/MediaQueueRow.tsx")).toContain('data-testid="queue-select-item"');
    expect(read("Media/MediaConverter/QueueTools.tsx")).toContain('data-testid="queue-all-visible"');
    expect(read("Media/MediaConverter/TrackPicker.tsx")).toContain("selected.includes(track.index)");
    expect(read("Media/VideoTrimmer/Favorites.tsx")).toContain("item.enabled && !!range");
  });
});
