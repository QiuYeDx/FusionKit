import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  isOverwriteRecoveryCandidateEvent,
  LocalSubtitleOverwriteRecoveryList,
  RecoveryError,
} from "./LocalSubtitleOverwriteRecoveryPrompt";
import { unannouncedRecoveries } from "./overwrite-recovery-view";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en", resolvedLanguage: "en" },
  }),
}));

vi.mock("@/utils/toast", () => ({ toast: Object.assign(vi.fn(), { warning: vi.fn(), success: vi.fn(), dismiss: vi.fn() }) }));

const labels = {
  itemTitle: (format: string) => `${format} subtitle`,
  chooseDirectory: "Choose folder",
  retry: "Retry",
  working: "Working",
  failedBefore: "Failed before",
  directions: { finalize: "Complete replacement", rollback: "Restore previous file" },
} as const;

const item = {
  recoveryId: "private-recovery-id",
  displayCode: "ABCDEF123456",
  format: "SRT",
  direction: "finalize",
  state: "pending",
  createdAt: 1_768_435_200_000,
  requiresDirectorySelection: true,
} as const;

const render = (overrides: Record<string, unknown> = {}, actionRecoveryId: string | null = null) => renderToStaticMarkup(
  <LocalSubtitleOverwriteRecoveryList items={[{ ...item, ...overrides } as never]} actionRecoveryId={actionRecoveryId} locale="en" labels={labels} onRecover={vi.fn()} />,
);

describe("LocalSubtitleOverwriteRecoveryList", () => {
  it("says what will happen to the file without exposing opaque ids", () => {
    const markup = render();
    expect(markup).toContain("SRT subtitle");
    expect(markup).toContain("Complete replacement");
    expect(markup).toMatch(/<button[^>]*>[\s\S]*Choose folder[\s\S]*<\/button>/);
    expect(markup).not.toContain("Failed before");
    expect(markup).not.toMatch(/private-recovery-id|taskId|recoveryId|outputPath|file:\/\//);
  });

  it("shows a failed attempt, and a disabled button while it works", () => {
    const markup = render({ direction: "rollback", state: "retry_failed", requiresDirectorySelection: false }, item.recoveryId);
    expect(markup).toContain("Restore previous file");
    expect(markup).toContain("Failed before");
    expect(markup).toContain("Working");
    expect(markup).toContain("disabled");
  });

  it("falls back without throwing when createdAt is outside the JS Date range", () => {
    expect(render({ createdAt: Number.MAX_SAFE_INTEGER })).toContain(String(Number.MAX_SAFE_INTEGER));
  });
});

describe("announcing", () => {
  it("announces each interrupted file once", () => {
    const other = { ...item, recoveryId: "b" };
    expect(unannouncedRecoveries([item, other], new Set())).toEqual([item.recoveryId, "b"]);
    expect(unannouncedRecoveries([item, other], new Set([item.recoveryId]))).toEqual(["b"]);
    expect(unannouncedRecoveries([], new Set(["b"]))).toEqual([]);
  });
});

describe("RecoveryError", () => {
  it.each([
    ["output_write_failed", "recovery_pending"],
    ["resource_busy", "invalid_state"],
    ["directory_authorization_required", "directory_authorization_required"],
    ["authorization_expired", "directory_authorization_required"],
  ])("maps %s to the expected user-facing recovery message", (code, key) => {
    const markup = renderToStaticMarkup(<RecoveryError code={code} />);

    expect(markup).toContain(
      `local_transcriber.overwrite_recovery.error.${key}`,
    );
    expect(markup).not.toContain("line-clamp-1");
  });
});

describe("overwrite recovery task event refresh", () => {
  it("recognizes output failures that can leave a pending recovery", () => {
    expect(isOverwriteRecoveryCandidateEvent({
      event: {
        type: "task-updated",
        task: {
          error: { code: "output_write_failed" },
          artifactResults: [],
        },
      },
    } as never)).toBe(true);
    expect(isOverwriteRecoveryCandidateEvent({
      event: {
        type: "task-updated",
        task: {
          artifactResults: [
            { status: "failed", errorCode: "output_write_failed" },
          ],
        },
      },
    } as never)).toBe(true);
    expect(isOverwriteRecoveryCandidateEvent({
      event: {
        type: "task-removed",
      },
    } as never)).toBe(false);
  });
});
