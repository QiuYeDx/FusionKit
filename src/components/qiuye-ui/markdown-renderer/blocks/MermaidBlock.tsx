"use client";

import React, { memo, useState, useEffect, useRef, useId, useCallback } from "react";
import { createPortal } from "react-dom";
import { Code, Eye, AlertCircle, Maximize2 } from "lucide-react";
import { Dialog } from "radix-ui";
import { useTheme } from "next-themes";
import {
  CodeBlock,
  type CodeBlockColorThemeName,
  type CodeBlockThemeConfig,
} from "@/components/qiuye-ui/code-block";
import type { PrismTheme } from "prism-react-renderer";
import { motion, AnimatePresence, useReducedMotion } from "motion/react";
import { Button } from "@/components/ui/button";
import {
  DEFAULT_MERMAID_BLOCK_LABELS,
  type MermaidBlockLabels,
} from "../markdown-labels";
import { useMarkdownThemeStyle } from "../markdown-theme-context";
import styles from "../markdown-renderer.module.css";
import { MermaidFullscreen } from "./MermaidFullscreen";

// ============================================
// Mermaid 动态导入与主题
// ============================================

type MermaidAPI = typeof import("mermaid").default;
let mermaidPromise: Promise<MermaidAPI> | null = null;

function loadMermaid(): Promise<MermaidAPI> {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((m) => m.default);
  }
  return mermaidPromise;
}

const MERMAID_FONT_FAMILY =
  '"Inter", "Fira Code", "Monaco", "Menlo", "Ubuntu Mono", "Consolas", "source-code-pro", monospace';

interface MermaidThemePalette {
  background: string;
  text: string;
  mutedText: string;
  nodeFill: string;
  nodeStroke: string;
  clusterFill: string;
  clusterStroke: string;
  edgeLabelFill: string;
  edgeLabelStroke: string;
  noteFill: string;
  noteStroke: string;
  line: string;
  grid: string;
  pie: string[];
}

function getMermaidPalette(
  colorTheme: CodeBlockColorThemeName | undefined,
  isDark: boolean,
): MermaidThemePalette {
  const isQiuvision = colorTheme === "qiuvision";

  if (isQiuvision) {
    return isDark
      ? {
          background: "#1A1A1A",
          text: "#ECECEC",
          mutedText: "#B8B1A2",
          nodeFill: "#25231E",
          nodeStroke: "#D6C8A6",
          clusterFill: "#1F1E1A",
          clusterStroke: "rgba(214, 200, 166, 0.42)",
          edgeLabelFill: "#1A1A1A",
          edgeLabelStroke: "rgba(214, 200, 166, 0.28)",
          noteFill: "#2B271E",
          noteStroke: "#D6C8A6",
          line: "#C9B889",
          grid: "rgba(214, 200, 166, 0.18)",
          pie: [
            "#D6C8A6",
            "#BFA66F",
            "#9D7A43",
            "#E7DCC3",
            "#8E714A",
            "#CBB98D",
          ],
        }
      : {
          background: "#FAFAFA",
          text: "#1F1F1F",
          mutedText: "#6F6659",
          nodeFill: "#FBF8F0",
          nodeStroke: "#A07A44",
          clusterFill: "#F7F2E8",
          clusterStroke: "rgba(160, 122, 68, 0.36)",
          edgeLabelFill: "#FAFAFA",
          edgeLabelStroke: "rgba(160, 122, 68, 0.24)",
          noteFill: "#F6EEDC",
          noteStroke: "#A07A44",
          line: "#9B7847",
          grid: "rgba(160, 122, 68, 0.16)",
          pie: [
            "#A07A44",
            "#C2A36E",
            "#E4D3AD",
            "#765932",
            "#B78D4C",
            "#F1E7D1",
          ],
        };
  }

  return {
    background: isDark ? "#09090B" : "#FFFFFF",
    text: isDark ? "#FAFAFA" : "#18181B",
    mutedText: isDark ? "#A1A1AA" : "#71717A",
    nodeFill: isDark ? "#18181B" : "#F4F4F5",
    nodeStroke: isDark ? "#52525B" : "#A1A1AA",
    clusterFill: isDark ? "#111113" : "#FAFAFA",
    clusterStroke: isDark ? "#3F3F46" : "#D4D4D8",
    edgeLabelFill: isDark ? "#09090B" : "#FFFFFF",
    edgeLabelStroke: isDark ? "#27272A" : "#E4E4E7",
    noteFill: isDark ? "#18181B" : "#F4F4F5",
    noteStroke: isDark ? "#52525B" : "#A1A1AA",
    line: isDark ? "#A1A1AA" : "#71717A",
    grid: isDark ? "rgba(161, 161, 170, 0.18)" : "rgba(113, 113, 122, 0.16)",
    pie: isDark
      ? ["#FAFAFA", "#D4D4D8", "#A1A1AA", "#71717A", "#52525B", "#3F3F46"]
      : ["#18181B", "#3F3F46", "#71717A", "#A1A1AA", "#D4D4D8", "#E4E4E7"],
  };
}

function getMermaidThemeVariables(
  palette: MermaidThemePalette,
  isDark: boolean,
) {
  const [pie1, pie2, pie3, pie4, pie5, pie6] = palette.pie;

  return {
    darkMode: isDark,
    background: palette.background,
    primaryColor: palette.nodeFill,
    primaryTextColor: palette.text,
    primaryBorderColor: palette.nodeStroke,
    lineColor: palette.line,
    secondaryColor: palette.clusterFill,
    tertiaryColor: palette.noteFill,
    mainBkg: palette.nodeFill,
    secondBkg: palette.clusterFill,
    tertiaryBkg: palette.noteFill,
    nodeBorder: palette.nodeStroke,
    clusterBkg: palette.clusterFill,
    clusterBorder: palette.clusterStroke,
    edgeLabelBackground: palette.edgeLabelFill,
    textColor: palette.text,
    nodeTextColor: palette.text,
    titleColor: palette.text,
    noteBkgColor: palette.noteFill,
    noteTextColor: palette.text,
    noteBorderColor: palette.noteStroke,
    actorBkg: palette.nodeFill,
    actorBorder: palette.nodeStroke,
    actorTextColor: palette.text,
    signalColor: palette.line,
    signalTextColor: palette.text,
    labelBoxBkgColor: palette.edgeLabelFill,
    labelBoxBorderColor: palette.edgeLabelStroke,
    labelTextColor: palette.text,
    loopTextColor: palette.text,
    activationBkgColor: palette.clusterFill,
    activationBorderColor: palette.nodeStroke,
    sequenceNumberColor: palette.background,
    sectionBkgColor: palette.nodeFill,
    altSectionBkgColor: palette.clusterFill,
    gridColor: palette.grid,
    taskBorderColor: palette.nodeStroke,
    taskBkgColor: palette.nodeFill,
    activeTaskBkgColor: palette.clusterFill,
    activeTaskBorderColor: palette.nodeStroke,
    doneTaskBkgColor: palette.clusterFill,
    doneTaskBorderColor: palette.clusterStroke,
    critBorderColor: palette.nodeStroke,
    critBkgColor: palette.noteFill,
    todayLineColor: palette.line,
    pie1,
    pie2,
    pie3,
    pie4,
    pie5,
    pie6,
    pieOuterStrokeColor: palette.background,
    pieTitleTextSize: "18px",
    pieSectionTextColor: palette.text,
    pieLegendTextColor: palette.text,
    pieStrokeColor: palette.background,
  };
}

function getMermaidThemeCss(palette: MermaidThemePalette): string {
  return `
    .node rect,
    .node circle,
    .node ellipse,
    .node polygon,
    .node path,
    .classGroup rect,
    .classGroup line,
    .stateGroup rect,
    .note rect,
    rect.actor {
      rx: 10px;
      ry: 10px;
    }

    .node rect,
    .node circle,
    .node ellipse,
    .node polygon,
    .node path,
    .classGroup rect,
    .stateGroup rect,
    .note rect,
    rect.actor {
      fill: ${palette.nodeFill};
      stroke: ${palette.nodeStroke};
      stroke-width: 1.15px;
    }

    .cluster rect {
      fill: ${palette.clusterFill};
      stroke: ${palette.clusterStroke};
      stroke-width: 1.05px;
    }

    .edgeLabel rect,
    .edgeLabel .labelBkg,
    .label-container {
      fill: ${palette.edgeLabelFill};
      stroke: ${palette.edgeLabelStroke};
      rx: 8px;
      ry: 8px;
    }

    .flowchart-link,
    .edge-thickness-normal,
    .edge-thickness-thick,
    .messageLine0,
    .messageLine1 {
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    .flowchart-link,
    .edgePath .path,
    path.relation,
    .messageLine0,
    .messageLine1 {
      stroke: ${palette.line};
    }

    marker path,
    .arrowheadPath {
      fill: ${palette.line};
      stroke: ${palette.line};
    }

    text,
    .label,
    .nodeLabel,
    .edgeLabel,
    .messageText,
    text.actor,
    .titleText {
      fill: ${palette.text};
      color: ${palette.text};
    }

    .edgeLabel {
      color: ${palette.text};
    }

    .cluster text,
    .noteText,
    .loopText,
    .labelText {
      fill: ${palette.mutedText};
      color: ${palette.mutedText};
    }
  `;
}

// ============================================
// MermaidBlock 组件
// ============================================

const CONTENT_HEIGHT_EASE: [number, number, number, number] = [
  0.22, 1, 0.36, 1,
];

/** 渲染错误：语法无效时在渲染期再映射为文案，避免文案变化触发重新渲染图表 */
type MermaidRenderError =
  | { kind: "invalid" }
  | { kind: "failed"; message?: string };

export interface MermaidBlockProps {
  children: string;
  stickyLineNumbers?: boolean;
  colorTheme?: CodeBlockColorThemeName;
  customTheme?: CodeBlockThemeConfig | PrismTheme;
  /** 是否显示 Mermaid 容器阴影 */
  showContainerShadow?: boolean;
  /** 界面文案（用于国际化），未传入的字段使用 `DEFAULT_MERMAID_BLOCK_LABELS` */
  labels?: Partial<MermaidBlockLabels>;
}

/** 流式输出时会随全文反复渲染，内容不变时用 memo 跳过 */
export const MermaidBlock = memo(function MermaidBlock({
  children,
  stickyLineNumbers = true,
  colorTheme,
  customTheme,
  showContainerShadow = false,
  labels: labelsProp,
}: MermaidBlockProps) {
  const labels = { ...DEFAULT_MERMAID_BLOCK_LABELS, ...labelsProp };
  const code = children.trim();
  const [showPreview, setShowPreview] = useState(true);
  const [svgContent, setSvgContent] = useState<string>("");
  const [error, setError] = useState<MermaidRenderError | null>(null);
  const errorMessage = error
    ? error.kind === "invalid"
      ? labels.invalidSyntax
      : error.message || labels.renderFailed
    : null;
  const [mounted, setMounted] = useState(false);
  const [isTouchDevice, setIsTouchDevice] = useState<boolean | null>(null);
  const { resolvedTheme } = useTheme();
  const isDark = !mounted || resolvedTheme !== "light";
  const containerRef = useRef<HTMLDivElement>(null);
  const contentMeasureRef = useRef<HTMLDivElement>(null);
  const uniqueId = useId();
  const mermaidIdBase = `mermaid-${uniqueId.replace(/:/g, "-")}`;
  const renderCountRef = useRef(0);
  const [contentHeight, setContentHeight] = useState<number | "auto">("auto");

  const [isFullscreen, setIsFullscreen] = useState(false);
  const fullscreenTriggerRef = useRef<HTMLButtonElement | null>(null);
  const markdownThemeStyle = useMarkdownThemeStyle();
  const prefersReducedMotion = useReducedMotion();
  const contentHeightTransition = prefersReducedMotion
    ? { duration: 0 }
    : { duration: 0.42, ease: CONTENT_HEIGHT_EASE };

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!mounted) return;

    const element = contentMeasureRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;

    let frameId = 0;
    const updateHeight = (entry?: ResizeObserverEntry) => {
      const nextHeight =
        entry?.borderBoxSize?.[0]?.blockSize ?? element.offsetHeight;
      if (nextHeight <= 0) return;

      setContentHeight((prevHeight) => {
        if (
          typeof prevHeight === "number" &&
          Math.abs(prevHeight - nextHeight) < 0.5
        ) {
          return prevHeight;
        }

        return nextHeight;
      });
    };

    updateHeight();

    const resizeObserver = new ResizeObserver(([entry]) => {
      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(() => updateHeight(entry));
    });
    resizeObserver.observe(element);

    return () => {
      cancelAnimationFrame(frameId);
      resizeObserver.disconnect();
    };
  }, [mounted]);

  useEffect(() => {
    if (!mounted) return;

    const hoverFineQuery = window.matchMedia(
      "(hover: hover) and (pointer: fine)",
    );
    const coarsePointerQuery = window.matchMedia("(pointer: coarse)");

    const updateDeviceMode = () => {
      const hasTouchInput = navigator.maxTouchPoints > 0;
      setIsTouchDevice(
        coarsePointerQuery.matches ||
          (hasTouchInput && !hoverFineQuery.matches),
      );
    };

    updateDeviceMode();
    hoverFineQuery.addEventListener("change", updateDeviceMode);
    coarsePointerQuery.addEventListener("change", updateDeviceMode);

    return () => {
      hoverFineQuery.removeEventListener("change", updateDeviceMode);
      coarsePointerQuery.removeEventListener("change", updateDeviceMode);
    };
  }, [mounted]);

  useEffect(() => {
    if (!mounted || !showPreview) return;

    let cancelled = false;

    const initAndRender = async () => {
      try {
        setError(null);

        const mermaid = await loadMermaid();
        if (cancelled) return;

        const mermaidPalette = getMermaidPalette(colorTheme, isDark);

        mermaid.initialize({
          startOnLoad: false,
          theme: "base",
          securityLevel: "loose",
          htmlLabels: true,
          fontFamily: MERMAID_FONT_FAMILY,
          flowchart: {
            curve: "natural",
          },
          themeVariables: getMermaidThemeVariables(mermaidPalette, isDark),
          themeCSS: getMermaidThemeCss(mermaidPalette),
        });

        const isValid = await mermaid.parse(code);
        if (cancelled) return;

        if (!isValid) {
          setError({ kind: "invalid" });
          return;
        }

        renderCountRef.current += 1;
        const mermaidId = `${mermaidIdBase}-${renderCountRef.current}`;
        const { svg } = await mermaid.render(mermaidId, code);
        if (cancelled) return;

        setSvgContent(svg);
      } catch (err) {
        if (cancelled) return;
        console.error("Mermaid render error:", err);
        setError({
          kind: "failed",
          message: err instanceof Error ? err.message : undefined,
        });
      }
    };

    initAndRender();

    return () => {
      cancelled = true;
    };
  }, [mounted, code, showPreview, mermaidIdBase, colorTheme, isDark]);

  const enterFullscreen = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      fullscreenTriggerRef.current = event.currentTarget;
      setIsFullscreen(true);
    },
    [],
  );

  const exitFullscreen = useCallback(() => {
    setIsFullscreen(false);
  }, []);

  // 关闭后立即交还焦点，不等退场动画结束
  useEffect(() => {
    if (isFullscreen || !fullscreenTriggerRef.current) return;
    fullscreenTriggerRef.current.focus({ preventScroll: true });
    fullscreenTriggerRef.current = null;
  }, [isFullscreen]);

  if (!mounted) {
    return (
      <div
        className="mermaid-block rounded-lg bg-muted/20 p-4"
        data-container-shadow={showContainerShadow ? "true" : undefined}
      >
        <div className="flex items-center justify-center py-8 text-muted-foreground">
          {labels.loading}
        </div>
      </div>
    );
  }

  const renderSvgContent = () => {
    if (error) {
      return (
        <div className="flex flex-col items-center justify-center gap-2 text-destructive">
          <AlertCircle className="h-6 w-6" />
          <span className="text-sm">{errorMessage}</span>
        </div>
      );
    }

    if (!svgContent) {
      return (
        <div className="flex items-center justify-center py-4 text-muted-foreground text-sm">
          {labels.rendering}
        </div>
      );
    }

    return (
      <div
        className="mermaid-svg-container pointer-events-none"
        dangerouslySetInnerHTML={{ __html: svgContent }}
      />
    );
  };

  return (
    <>
      <div
        className="mermaid-block rounded-lg overflow-hidden"
        data-container-shadow={showContainerShadow ? "true" : undefined}
      >
        <div className="mermaid-toolbar flex items-center justify-between pl-4 pr-2 py-2 bg-muted/30">
          <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
            Mermaid
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowPreview(false)}
              className={`relative flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                !showPreview
                  ? "text-primary"
                  : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
              }`}
              title={labels.codeTabTitle}
            >
              {!showPreview && (
                <motion.span
                  layoutId={`${mermaidIdBase}-tab-bg`}
                  className="absolute inset-0 bg-primary/10 rounded-md"
                  transition={{ type: "spring", bounce: 0.2, duration: 0.4 }}
                />
              )}
              <Code className="relative h-3.5 w-3.5" />
              <span className="relative">{labels.codeTab}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowPreview(true)}
              className={`relative flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                showPreview
                  ? "text-primary"
                  : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
              }`}
              title={labels.previewTabTitle}
            >
              {showPreview && (
                <motion.span
                  layoutId={`${mermaidIdBase}-tab-bg`}
                  className="absolute inset-0 bg-primary/10 rounded-md"
                  transition={{ type: "spring", bounce: 0.2, duration: 0.4 }}
                />
              )}
              <Eye className="relative h-3.5 w-3.5" />
              <span className="relative">{labels.previewTab}</span>
            </button>
          </div>
        </div>

        <motion.div
          className="mermaid-content group/mermaid relative overflow-hidden"
          animate={{ height: contentHeight }}
          transition={contentHeightTransition}
        >
          <div ref={contentMeasureRef} className="relative">
            <AnimatePresence mode="popLayout" initial={false}>
              {showPreview ? (
                <motion.div
                  key="preview"
                  initial={{ opacity: 0, x: "50%" }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: "50%" }}
                  transition={{ duration: 0.5, type: "spring", bounce: 0 }}
                  ref={containerRef}
                  className="mermaid-preview relative flex justify-center p-6 min-h-[120px]"
                >
                  {renderSvgContent()}
                  {svgContent && !error && (
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={enterFullscreen}
                      className="absolute top-2 right-2 size-8 md:opacity-0 md:group-hover/mermaid:opacity-100 md:focus-visible:opacity-100"
                      title={labels.enterFullscreen}
                    >
                      <Maximize2 className="h-4 w-4" />
                    </Button>
                  )}
                </motion.div>
              ) : (
                <motion.div
                  key="code"
                  initial={{ opacity: 0, x: "-50%" }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: "-50%" }}
                  transition={{ duration: 0.5, type: "spring", bounce: 0 }}
                >
                  <CodeBlock
                    language="mermaid"
                    isDark={isDark}
                    stickyLineNumbers={stickyLineNumbers}
                    colorTheme={colorTheme}
                    customTheme={customTheme}
                  >
                    {code}
                  </CodeBlock>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </motion.div>
      </div>

      {createPortal(
        // 渲染到 body，避免祖先元素的 transform、overflow 影响全屏定位；
        // 脱离根节点后需要重新带上 MarkdownRenderer 的样式作用域与主题变量
        <div className={styles.root} style={markdownThemeStyle}>
          <Dialog.Root open={isFullscreen} onOpenChange={setIsFullscreen}>
            <AnimatePresence>
              {isFullscreen && (
                <MermaidFullscreen
                  key="mermaid-fullscreen"
                  svgContent={svgContent}
                  labels={labels}
                  isTouchDevice={isTouchDevice}
                  onClose={exitFullscreen}
                />
              )}
            </AnimatePresence>
          </Dialog.Root>
        </div>,
        document.body,
      )}
    </>
  );
});
