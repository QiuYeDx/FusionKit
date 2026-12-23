"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  motion,
  useIsPresent,
  useMotionValueEvent,
  useReducedMotion,
} from "motion/react";
import { RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";
import { Dialog } from "radix-ui";
import { Button } from "@/components/ui/button";
import { usePreventScroll } from "@/hooks/use-prevent-scroll";
import { useZoomPan } from "@/hooks/use-zoom-pan";
import type { MermaidBlockLabels } from "../markdown-labels";

const MIN_SCALE = 0.25;
const MAX_SCALE = 4;
const BUTTON_ZOOM_FACTOR = 1.3;
const EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

const TOOLBAR_SURFACE_CLASS =
  "pointer-events-auto rounded-2xl border border-border/40 bg-background/72 shadow-lg shadow-black/5 backdrop-blur-md";
const TOOLBAR_BUTTON_CLASS =
  "p-2 rounded-md text-muted-foreground cursor-pointer hover:text-foreground hover:bg-muted/50 aria-disabled:opacity-40 aria-disabled:cursor-not-allowed transition-colors";

/** 空格键需要留给工具栏按钮，不能被滚动拦截吞掉 */
const ignoreButtonTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement && target.closest("button") !== null;

interface MermaidFullscreenProps {
  svgContent: string;
  labels: MermaidBlockLabels;
  isTouchDevice: boolean | null;
  onClose: () => void;
}

/**
 * Mermaid 图表的全屏预览层，需要放在 `Dialog.Root` 与 `AnimatePresence` 之内。
 * 每次打开都重新挂载，缩放与位移状态随之归零。
 */
export function MermaidFullscreen({
  svgContent,
  labels,
  isTouchDevice,
  onClose,
}: MermaidFullscreenProps) {
  const isPresent = useIsPresent();
  const reduceMotion = useReducedMotion() ?? false;
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const svgContainerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGElement | null>(null);
  const [scalePercent, setScalePercent] = useState(100);

  const { x, y, scale, zoomBy, reset, handleKey } = useZoomPan({
    surfaceRef,
    contentRef: svgRef,
    enabled: isPresent,
    minScale: MIN_SCALE,
    maxScale: MAX_SCALE,
    boundary: "loose",
    doubleTapScale: 2,
  });

  usePreventScroll({ enabled: isPresent, ignoreTarget: ignoreButtonTarget });

  useLayoutEffect(() => {
    svgRef.current = svgContainerRef.current?.querySelector("svg") ?? null;
  }, [svgContent]);

  // 退场途中被重新打开时 Radix 不会再次自动聚焦
  useEffect(() => {
    if (isPresent) surfaceRef.current?.focus({ preventScroll: true });
  }, [isPresent]);

  useMotionValueEvent(scale, "change", (latest) => {
    setScalePercent(Math.round(latest * 100));
  });

  const overlayMotion = {
    initial: { opacity: 0 },
    animate: {
      opacity: 1,
      transition: reduceMotion
        ? { duration: 0.14, ease: "linear" as const }
        : { duration: 0.28, ease: EASE },
    },
    exit: {
      opacity: 0,
      transition: reduceMotion
        ? { duration: 0.12, ease: "linear" as const }
        : { duration: 0.18, ease: EASE },
    },
  };

  /** 各浮动面板的进出场，只有位移方向与延迟不同 */
  const getPanelMotion = (
    offset: { x?: number; y: number; scale?: number },
    delay: number,
  ) => {
    const hidden = reduceMotion
      ? { opacity: 0 }
      : { opacity: 0, filter: "blur(10px)", ...offset };
    return {
      initial: hidden,
      animate: {
        opacity: 1,
        x: 0,
        y: 0,
        scale: 1,
        filter: "blur(0px)",
        transition: reduceMotion
          ? { duration: 0.16, ease: "linear" as const }
          : { duration: 0.36, ease: EASE, delay },
      },
      exit: {
        ...hidden,
        transition: reduceMotion
          ? { duration: 0.12, ease: "linear" as const }
          : { duration: 0.2, ease: EASE },
      },
    };
  };

  const toolbarInfo = (
    <div className="flex items-center gap-2">
      <span className="text-sm font-medium text-muted-foreground">
        {labels.fullscreenTitle}
      </span>
      <span className="text-xs tabular-nums text-muted-foreground/60">
        {scalePercent}%
      </span>
    </div>
  );

  const toolbarControls = (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => zoomBy(1 / BUTTON_ZOOM_FACTOR)}
        aria-disabled={scalePercent <= MIN_SCALE * 100 || undefined}
        className={TOOLBAR_BUTTON_CLASS}
        title={labels.zoomOut}
        aria-label={labels.zoomOut}
      >
        <ZoomOut className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={() => zoomBy(BUTTON_ZOOM_FACTOR)}
        aria-disabled={scalePercent >= MAX_SCALE * 100 || undefined}
        className={TOOLBAR_BUTTON_CLASS}
        title={labels.zoomIn}
        aria-label={labels.zoomIn}
      >
        <ZoomIn className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={() => reset()}
        className={TOOLBAR_BUTTON_CLASS}
        title={labels.resetView}
        aria-label={labels.resetView}
      >
        <RotateCcw className="h-4 w-4" />
      </button>
      <div className="mx-1 h-4 w-px bg-border/50" />
      <button
        type="button"
        onClick={onClose}
        className={TOOLBAR_BUTTON_CLASS}
        title={labels.exitFullscreenTitle}
        aria-label={labels.exitFullscreenTitle}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );

  return (
    <Dialog.Content
      asChild
      forceMount
      aria-describedby={undefined}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        surfaceRef.current?.focus({ preventScroll: true });
      }}
      // 焦点由 MermaidBlock 在关闭时交还给全屏按钮
      onCloseAutoFocus={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (handleKey(event)) event.preventDefault();
      }}
    >
      <motion.div
        ref={surfaceRef}
        className="mermaid-fullscreen-overlay pointer-events-auto fixed inset-0 z-[9999] cursor-grab touch-none overflow-hidden outline-none select-none data-dragging:cursor-grabbing"
        onClick={(event) => event.stopPropagation()}
        {...overlayMotion}
      >
        <Dialog.Title className="sr-only">
          {labels.fullscreenDialog}
        </Dialog.Title>

        <div className="absolute inset-0 bg-background/95 backdrop-blur-sm" />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,rgba(124,167,255,0.08),transparent_45%),radial-gradient(circle_at_bottom,rgba(214,200,166,0.08),transparent_42%)]" />

        {/* 上下留白一致，保证图表中心与手势区域中心重合 */}
        <div className="absolute inset-0 overflow-hidden px-4 py-20 sm:px-6">
          <motion.div
            className="flex h-full w-full items-center justify-center"
            {...getPanelMotion({ y: 20, scale: 0.985 }, 0.06)}
          >
            {svgContent ? (
              <motion.div
                ref={svgContainerRef}
                className="mermaid-svg-container pointer-events-none"
                style={{ x, y, scale }}
                dangerouslySetInnerHTML={{ __html: svgContent }}
              />
            ) : (
              <div className="text-sm text-muted-foreground">
                {labels.rendering}
              </div>
            )}
          </motion.div>
        </div>

        <div className="pointer-events-none absolute inset-x-0 top-[max(0.75rem,env(safe-area-inset-top))] px-3 sm:px-4">
          <motion.div
            className={`flex items-center justify-between px-4 py-3 md:hidden ${TOOLBAR_SURFACE_CLASS}`}
            {...getPanelMotion({ y: -18 }, 0.04)}
          >
            {toolbarInfo}
            {toolbarControls}
          </motion.div>

          <div className="hidden items-start justify-between gap-4 md:flex">
            <motion.div
              className={`w-fit px-4 py-3 ${TOOLBAR_SURFACE_CLASS}`}
              {...getPanelMotion({ x: -16, y: -18 }, 0.04)}
            >
              {toolbarInfo}
            </motion.div>
            <motion.div
              className={`w-fit px-3 py-2 ${TOOLBAR_SURFACE_CLASS}`}
              {...getPanelMotion({ x: 16, y: -18 }, 0.08)}
            >
              {toolbarControls}
            </motion.div>
          </div>
        </div>

        {isTouchDevice === false && (
          <motion.div
            className="pointer-events-none absolute bottom-4 left-4 flex items-center gap-4 rounded-full border border-border/35 bg-muted/45 px-4 py-2 text-xs text-muted-foreground backdrop-blur-md"
            {...getPanelMotion({ y: 14 }, 0.1)}
          >
            <span>{labels.hintWheelZoom}</span>
            <span className="h-3 w-px bg-border/50" />
            <span>{labels.hintDragPan}</span>
            <span className="h-3 w-px bg-border/50" />
            <span>{labels.hintEscExit}</span>
          </motion.div>
        )}

        {isTouchDevice === true && (
          <motion.div
            className="pointer-events-none absolute inset-x-0 bottom-[max(2rem,env(safe-area-inset-bottom))] flex justify-center px-4"
            {...getPanelMotion({ y: 14 }, 0.1)}
          >
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              className="pointer-events-auto h-11 rounded-full border-border/40 bg-background/78 px-5 text-sm text-foreground shadow-lg shadow-black/5 backdrop-blur-md hover:bg-background/88"
            >
              <X className="h-4 w-4" />
              {labels.exitFullscreen}
            </Button>
          </motion.div>
        )}
      </motion.div>
    </Dialog.Content>
  );
}
