import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { MonitorX } from "lucide-react";
import { SmoothCorners } from "@/components/qiuye-ui/smooth-corners";
import type { RecorderSnapshot, RecordingItem } from "@/audio-recorder/contract";
import { getRecorderController, recorderErrorCodeOf, useRecorderState, type RecorderController } from "@/services/audio-recorder/controller";
import { useAudioRecorderPreferences } from "@/store/tools/media/useAudioRecorderPreferences";
import { showToast } from "@/utils/toast";
import ToolPageHeader from "../../_shared/ToolPageHeader";
import { TOOL_META, isAudioRecorderSupported } from "../../_shared/toolMeta";
import { ToolDetailLayout } from "../../_shared/ui/ToolDetailLayout";
import { ERROR_LABELS, shortcutNotices } from "./labels";
import { RecordPanel } from "./RecordPanel";
import { RecorderSettings } from "./RecorderSettings";
import { RecordingsList } from "./RecordingsList";
import { ShortcutsPanel } from "./ShortcutsPanel";

/**
 * 录音 (audio recorder): records what the computer plays, not the microphone, in the main process
 * (docs/features/audio-recorder/design.md). The route exists on every platform; where the recorder
 * does not run the page keeps its header and explains, without a redirect, so Escape and Back work
 * as on any tool page.
 */
export default function AudioRecorder() {
  const { t } = useTranslation("recorder");
  const header = <ToolPageHeader meta={TOOL_META.audioRecorder} title={t("title")} description={t("description")} />;
  if (!isAudioRecorderSupported()) return <UnsupportedPlatform header={header} />;
  return <RecorderWorkbench header={header} />;
}

/** A recording that ends while the page is open says how: saved, or why not. What had ended before the page opened is not news. */
function useRecordingOutcomes(snapshot: RecorderSnapshot | null) {
  const { t } = useTranslation("recorder");
  const seen = useRef<Map<string, RecordingItem["status"]> | null>(null);
  useEffect(() => {
    if (!snapshot) return;
    const previous = seen.current;
    const next = new Map<string, RecordingItem["status"]>();
    for (const item of snapshot.recordings) {
      next.set(item.id, item.status);
      if (!previous) continue;
      const before = previous.get(item.id);
      if (before === "encoding" && item.status === "done") showToast(t("toast.saved", { name: item.fileName }), "success");
      else if (before === "encoding" && item.status === "failed") showToast(t("toast.failed", { reason: t(ERROR_LABELS[item.failure ?? "unknown"]) }), "error");
      else if (before === "interrupted" && item.status === "done") showToast(t("toast.recovered", { name: item.fileName }), "success");
    }
    seen.current = next;
  }, [snapshot, t]);
}

/** Leaving the page does not stop a recording: said once, as the other background tools do. */
function useBackgroundNotice(running: boolean) {
  const { t } = useTranslation("recorder");
  const latest = useRef({ running, notice: t("toast.background") });
  latest.current = { running, notice: t("toast.background") };
  useEffect(() => () => {
    if (latest.current.running) showToast(latest.current.notice);
  }, []);
}

/**
 * A recording started by a global shortcut is made by the main process, which has no access to the
 * page's settings: it is told them whenever they change (and what to say, in this language).
 */
function useShortcutPreferences(controller: RecorderController) {
  const { t } = useTranslation("recorder");
  const { format, bitrateKbps, excludeOwnAudio, preventSleep } = useAudioRecorderPreferences();
  const namePrefix = t("file_prefix");
  useEffect(() => {
    controller.syncPreferences({
      start: { format, bitrateKbps, excludeOwnAudio, preventSleep, namePrefix },
      notices: shortcutNotices(t),
    }).catch(() => undefined);
  }, [controller, format, bitrateKbps, excludeOwnAudio, preventSleep, namePrefix, t]);
}

function RecorderWorkbench({ header }: { header: ReactNode }) {
  const { t, i18n } = useTranslation("recorder");
  const controller = getRecorderController();
  const state = useRecorderState(controller);
  const snapshot = state.snapshot;
  const phase = snapshot?.phase ?? "idle";
  useRecordingOutcomes(snapshot);
  useShortcutPreferences(controller);
  useBackgroundNotice(phase === "recording" || phase === "paused");
  const loadError = state.phase === "failed" && state.error ? t(ERROR_LABELS[state.error]) : null;

  return <div data-testid="audio-recorder" data-platform="supported" data-load={state.phase}>
    <ToolDetailLayout
      header={header}
      aside={(
        <div className="flex flex-col gap-4">
          <RecorderSettings snapshot={snapshot} phase={phase} controller={controller} />
          <ShortcutsPanel snapshot={snapshot} controller={controller} />
        </div>
      )}
      asideClassName="order-2 lg:static lg:order-1"
      mainClassName="order-1 lg:order-2"
    >
      {loadError ? (
        <p data-testid="recorder-load-error" role="alert" className="rounded-smooth-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs leading-5 text-destructive">{loadError}</p>
      ) : null}
      <RecordPanel snapshot={snapshot} controller={controller} />
      <RecordingsList snapshot={snapshot} controller={controller} language={i18n.language} />
    </ToolDetailLayout>
  </div>;
}

/** No settings and no recording: the header, then why the tool is missing here. */
function UnsupportedPlatform({ header }: { header: ReactNode }) {
  const { t } = useTranslation("recorder");
  return <div data-testid="audio-recorder" data-platform="unsupported">
    <ToolDetailLayout header={header} aside={null} asideClassName="hidden" className="lg:[&>div.grid]:grid-cols-1">
      <SmoothCorners
        radius={16}
        smoothing={0.72}
        data-testid="audio-recorder-unsupported"
        aria-labelledby="audio-recorder-unsupported-title"
        className="flex flex-col items-center gap-3 border bg-card px-6 py-10 text-center text-card-foreground"
        asChild
      >
        <section>
          <div className="flex size-10 items-center justify-center rounded-smooth-lg border bg-muted/40 text-foreground/70">
            <MonitorX aria-hidden className="size-5" />
          </div>
          <div className="min-w-0">
            <h2 id="audio-recorder-unsupported-title" className="text-sm font-semibold">{t("unsupported.title")}</h2>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">{t("unsupported.body")}</p>
          </div>
        </section>
      </SmoothCorners>
    </ToolDetailLayout>
  </div>;
}
