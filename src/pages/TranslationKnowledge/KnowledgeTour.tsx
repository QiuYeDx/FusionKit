import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";
import { Tour, type TourStep } from "@/components/qiuye-ui/tour";
import { useTourLabels } from "@/hooks/use-kit-labels";
import { Button } from "@/components/ui/button";
import { isShownLayer } from "@/lib/layers";

const TOUR_DONE_KEY = "translation-knowledge-tour-done";

export function useKnowledgeTour(ready: boolean) {
  const [tourOpen, updateTourOpen] = useState(false);
  const hasOpened = useRef(false);
  const setTourOpen = useCallback((open: boolean) => {
    if (open) hasOpened.current = true;
    updateTourOpen(open);
  }, []);

  useEffect(() => {
    if (!ready || tourOpen || hasOpened.current || localStorage.getItem(TOUR_DONE_KEY)) return;
    let timer: ReturnType<typeof setTimeout>;
    const openWhenVisible = () => {
      // Native preload and unrelated dialogs can outlive the library read.
      // A menu or list opened inside a dialog hides the dialog itself (Radix hideOthers): wait on both.
      if (document.querySelector('.app-loading-wrap, #app-loading-style')
        || Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-slot="popover-content"]'))
          .some(isShownLayer)) {
        timer = setTimeout(openWhenVisible, 200);
        return;
      }
      setTourOpen(true);
    };
    timer = setTimeout(openWhenVisible, 400);
    return () => clearTimeout(timer);
  }, [ready, tourOpen, setTourOpen]);

  return { tourOpen, setTourOpen };
}

export function KnowledgeTour({ open, onOpenChange }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("knowledge");
  const tourLabels = useTourLabels();
  const steps = useMemo<TourStep[]>(() => [
    {
      id: "collections",
      target: "#knowledge-tour-collections",
      title: t("tour.collections_title"),
      content: <div className="space-y-3">
        <p>{t("tour.collections_content")}</p>
        <p className="text-xs leading-5">{t("tour.collections_hint")}</p>
      </div>,
      placement: "right",
    },
    {
      id: "entries",
      target: "#knowledge-tour-add-term",
      title: t("tour.entries_title"),
      content: <div className="space-y-3">
        <p>{t("tour.entries_content")}</p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-smooth-md bg-muted px-3 py-2 text-sm text-foreground">
          <span>checkpoint</span><ArrowRight aria-hidden className="size-3.5 text-muted-foreground" /><span>{t("tour.term_example")}</span>
        </div>
        <p className="text-xs leading-5">{t("tour.entries_hint")}</p>
      </div>,
      placement: "top",
    },
    {
      id: "studio",
      target: "#knowledge-tour-studio",
      title: t("tour.studio_title"),
      content: <div className="space-y-3">
        <p>{t("tour.studio_content")}</p>
        <p className="text-xs leading-5">{t("tour.studio_hint")}</p>
      </div>,
      placement: "right",
    },
  ], [t]);
  const remember = () => localStorage.setItem(TOUR_DONE_KEY, "1");

  return <Tour
    animateSize
    steps={steps}
    labels={tourLabels}
    open={open}
    onOpenChange={onOpenChange}
    onFinish={remember}
    onSkip={remember}
    popoverWidth={360}
    popoverClassName="knowledge-tour-popover"
    spotlightClassName="knowledge-tour-spotlight"
    renderFooter={({ skip, previous, next, isFirstStep, isLastStep }) => (
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <Button data-testid="knowledge-tour-skip" variant="ghost" size="sm" className="h-7 px-2 text-xs text-muted-foreground" onClick={skip}>{t("tour.skip")}</Button>
        <div className="flex items-center gap-2">
          <Button data-testid="knowledge-tour-previous" variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={previous} disabled={isFirstStep}><ChevronLeft className="size-3.5" />{t("tour.previous")}</Button>
          <Button data-testid="knowledge-tour-next" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={next}>{t(isLastStep ? "tour.finish" : "tour.next")}{!isLastStep && <ChevronRight className="size-3.5" />}</Button>
        </div>
      </div>
    )}
    maskClosable
    scrollIntoView
  />;
}
