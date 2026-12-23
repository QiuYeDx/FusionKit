import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { TourLabels } from "@/components/qiuye-ui/tour";
import type { MarkdownRendererLabelsInput } from "@/components/qiuye-ui/markdown-renderer/markdown-labels";

/** The guided tours' own buttons, in the language of the interface. */
export function useTourLabels(): TourLabels {
  const { t } = useTranslation("common");
  return useMemo(() => ({
    skip: t("kit.tour.skip"),
    previous: t("kit.tour.previous"),
    previousCompact: t("kit.tour.previous"),
    next: t("kit.tour.next"),
    done: t("kit.tour.done"),
    stepStatus: (current, total) => t("kit.tour.step_status", { current, total }),
    targetUnavailable: t("kit.tour.target_unavailable"),
    preparing: t("kit.tour.preparing"),
  }), [t]);
}

/** Buttons and messages inside rendered Markdown: code blocks, images and diagrams. */
export function useMarkdownRendererLabels(): MarkdownRendererLabelsInput {
  const { t } = useTranslation("common");
  return useMemo(() => ({
    codeBlock: { expand: (lines) => t("kit.code.expand", { lines }), collapse: t("kit.code.collapse") },
    codeBlockPanel: { copy: t("kit.code.copy"), copied: t("kit.code.copied") },
    imageViewer: {
      emptySource: (alt) => alt ? t("kit.image.empty_named", { alt }) : t("kit.image.empty"),
      loadError: t("kit.image.load_error"),
      lightbox: (alt) => alt ? t("kit.image.view_named", { alt }) : t("kit.image.view"),
      open: (alt) => alt ? t("kit.image.view_named", { alt }) : t("kit.image.view"),
      close: t("kit.image.close"),
      previous: t("kit.image.previous"),
      next: t("kit.image.next"),
      position: (current, total) => t("kit.image.position", { current, total }),
    },
    mermaid: {
      loading: t("kit.diagram.loading"),
      rendering: t("kit.diagram.rendering"),
      invalidSyntax: t("kit.diagram.invalid"),
      renderFailed: t("kit.diagram.failed"),
      codeTab: t("kit.diagram.code"),
      codeTabTitle: t("kit.diagram.code_hint"),
      previewTab: t("kit.diagram.preview"),
      previewTabTitle: t("kit.diagram.preview_hint"),
      enterFullscreen: t("kit.diagram.fullscreen"),
      fullscreenTitle: t("kit.diagram.title"),
      fullscreenDialog: t("kit.diagram.title"),
      zoomOut: t("kit.diagram.zoom_out"),
      zoomIn: t("kit.diagram.zoom_in"),
      resetView: t("kit.diagram.reset"),
      exitFullscreenTitle: `${t("kit.diagram.exit")} (ESC)`,
      exitFullscreen: t("kit.diagram.exit"),
      hintWheelZoom: t("kit.diagram.hint_wheel"),
      hintDragPan: t("kit.diagram.hint_drag"),
      hintEscExit: t("kit.diagram.hint_esc"),
    },
  }), [t]);
}
