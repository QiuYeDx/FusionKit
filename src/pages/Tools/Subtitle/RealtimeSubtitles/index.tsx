import { useTranslation } from "react-i18next";
import { VolumeX } from "lucide-react";
import { SmoothCorners } from "@/components/qiuye-ui/smooth-corners";
import { getRealtime, useRealtimeState } from "@/services/realtime-subtitles/controller";
import ToolPageHeader from "../../_shared/ToolPageHeader";
import { TOOL_META } from "../../_shared/toolMeta";
import { ToolDetailLayout } from "../../_shared/ui/ToolDetailLayout";
import { CuePanel } from "./CuePanel";
import { ERROR_LABELS, isRealtimeSupported } from "./labels";
import { RealtimeSettings } from "./RealtimeSettings";
import { SessionPanel } from "./SessionPanel";

/**
 * 实时字幕 (docs/features/realtime-subtitles/design.md): live captions and transcripts for system and microphone audio.
 * Where the system sound cannot be captured, the page keeps its header and says why.
 */
export default function RealtimeSubtitles() {
  const { t } = useTranslation("realtime");
  const header = <ToolPageHeader meta={TOOL_META.realtimeSubtitles} title={t("title")} description={t("description")} />;
  if (!isRealtimeSupported()) return <div data-testid="realtime-subtitles" data-platform="unsupported">
    <ToolDetailLayout header={header} aside={null} asideClassName="hidden" className="lg:[&>div.grid]:grid-cols-1">
      <SmoothCorners radius={16} smoothing={0.72} className="flex flex-col items-center gap-3 border bg-card px-6 py-10 text-center text-card-foreground">
        <div className="flex size-10 items-center justify-center rounded-smooth-lg border bg-muted/40 text-foreground/70"><VolumeX aria-hidden className="size-5" /></div>
        <div><h2 className="text-sm font-semibold">{t("unsupported.title")}</h2><p className="mt-1 text-xs leading-5 text-muted-foreground">{t("unsupported.body")}</p></div>
      </SmoothCorners>
    </ToolDetailLayout>
  </div>;
  return <Workbench header={header} />;
}

function Workbench({ header }: { header: React.ReactNode }) {
  const { t } = useTranslation("realtime");
  const controller = getRealtime();
  const { status, error } = useRealtimeState(controller);
  return <div data-testid="realtime-subtitles" data-platform="supported" data-load={status ? "ready" : error ? "failed" : "loading"}>
    <ToolDetailLayout header={header} aside={<RealtimeSettings status={status} controller={controller} />} asideClassName="order-2 lg:static lg:order-1" mainClassName="order-1 lg:order-2">
      {error && !status ? <p role="alert" className="rounded-smooth-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs leading-5 text-destructive">{t(ERROR_LABELS[error])}</p> : null}
      <SessionPanel status={status} controller={controller} />
      <CuePanel status={status} controller={controller} />
    </ToolDetailLayout>
  </div>;
}
