import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { MonitorX } from "lucide-react";
import { SmoothCorners } from "@/components/qiuye-ui/smooth-corners";
import { getRecorderController, useRecorderState } from "@/services/audio-recorder/controller";
import ToolPageHeader from "../../_shared/ToolPageHeader";
import { TOOL_META, isAudioRecorderSupported } from "../../_shared/toolMeta";
import { ToolDetailLayout } from "../../_shared/ui/ToolDetailLayout";
import { ERROR_LABELS } from "./labels";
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

function RecorderWorkbench({ header }: { header: ReactNode }) {
  const { t, i18n } = useTranslation("recorder");
  const controller = getRecorderController();
  const state = useRecorderState(controller);
  const snapshot = state.snapshot;
  const phase = snapshot?.phase ?? "idle";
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
