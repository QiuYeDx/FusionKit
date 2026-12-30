import { useTranslation } from "react-i18next";
import { MonitorX } from "lucide-react";
import { SmoothCorners } from "@/components/qiuye-ui/smooth-corners";
import { getScreenRecorder, useScreenState } from "@/services/screen-recorder/controller";
import ToolPageHeader from "../../_shared/ToolPageHeader";
import { TOOL_META } from "../../_shared/toolMeta";
import { ToolDetailLayout } from "../../_shared/ui/ToolDetailLayout";
import { ERROR_LABELS, isScreenRecorderSupported } from "./labels";
import { RecordPanel } from "./RecordPanel";
import { RecordingsList } from "./RecordingsList";
import { ScreenRecorderSettings } from "./ScreenRecorderSettings";

/**
 * 录屏 (docs/features/screen-recorder/design.md): records a screen, a window or a part of a screen with the
 * system sound and a microphone. Where it does not run, the page keeps its header and says why.
 */
export default function ScreenRecorder() {
  const { t } = useTranslation("screen");
  const header = <ToolPageHeader meta={TOOL_META.screenRecorder} title={t("title")} description={t("description")} />;
  if (!isScreenRecorderSupported()) return <div data-testid="screen-recorder" data-platform="unsupported">
    <ToolDetailLayout header={header} aside={null} asideClassName="hidden" className="lg:[&>div.grid]:grid-cols-1">
      <SmoothCorners radius={16} smoothing={0.72} className="flex flex-col items-center gap-3 border bg-card px-6 py-10 text-center text-card-foreground">
        <div className="flex size-10 items-center justify-center rounded-smooth-lg border bg-muted/40 text-foreground/70"><MonitorX aria-hidden className="size-5" /></div>
        <div><h2 className="text-sm font-semibold">{t("unsupported.title")}</h2><p className="mt-1 text-xs leading-5 text-muted-foreground">{t("unsupported.body")}</p></div>
      </SmoothCorners>
    </ToolDetailLayout>
  </div>;
  return <Workbench header={header} />;
}

function Workbench({ header }: { header: React.ReactNode }) {
  const { t } = useTranslation("screen");
  const controller = getScreenRecorder();
  const { snapshot, error } = useScreenState(controller);
  return <div data-testid="screen-recorder" data-platform="supported" data-load={snapshot ? "ready" : error ? "failed" : "loading"}>
    <ToolDetailLayout header={header} aside={<ScreenRecorderSettings snapshot={snapshot} controller={controller} />}
      asideClassName="order-2 lg:static lg:order-1" mainClassName="order-1 lg:order-2">
      {error && !snapshot ? <p role="alert" className="rounded-smooth-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs leading-5 text-destructive">{t(ERROR_LABELS[error])}</p> : null}
      <RecordPanel snapshot={snapshot} controller={controller} />
      <RecordingsList snapshot={snapshot} controller={controller} />
    </ToolDetailLayout>
  </div>;
}
