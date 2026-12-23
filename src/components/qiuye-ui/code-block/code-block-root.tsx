"use client";

import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useMemo,
} from "react";
import { Highlight, type PrismTheme } from "prism-react-renderer";
import { ChevronDown, ChevronUp } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";

import { ScrollArea, ScrollBar } from "@/components/ui/scroll-area";

import { registerCodeBlockLanguages } from "./code-block-languages";
import {
  resolveCodeBlockTheme,
  themeVarsToCSSProperties,
  type CodeBlockColorThemeName,
  type CodeBlockThemeConfig,
} from "./code-block-themes";

registerCodeBlockLanguages();

// ============================================
// 公开导出（类型 + 工具）—— 从 code-block-themes 转导
// ============================================

export type {
  CodeBlockColorThemeName,
  CodeBlockThemeConfig,
  CodeBlockThemeVars,
  SyntaxPalette,
} from "./code-block-themes";

export {
  codeBlockThemes,
  CODE_BLOCK_COLOR_THEME_NAMES,
  createCodeBlockThemeVars,
  createSyntaxTheme,
  deriveThemeFromPrism,
  resolveCodeBlockTheme,
  themeVarsToCSSProperties,
} from "./code-block-themes";

// ============================================
// Diff 模式工具
// ============================================

/** Diff 行的基色 (RGB) — 参考 GitHub diff 配色 */
const DIFF_LINE_COLORS = {
  add: [46, 160, 67] as const,
  remove: [248, 81, 73] as const,
  info: [56, 139, 253] as const,
};

type DiffLineType = "add" | "remove" | "info";

const DIFF_HUNK_RE = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;

/**
 * 逐行判断 diff 行类型
 *
 * 只把成对出现的文件头（`---` 后紧跟 `+++`）识别为信息行。变更块内按 `@@` 声明的行数计数，
 * 因此被删除的 SQL 注释（`--- 注释`）等内容仍算作删除行。
 */
function getDiffLineTypes(lines: string[]): (DiffLineType | undefined)[] {
  const types: (DiffLineType | undefined)[] = [];
  // 当前变更块中尚未读到的旧行 / 新行数
  let oldLeft = 0;
  let newLeft = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.startsWith("@@")) {
      const hunk = DIFF_HUNK_RE.exec(line);
      oldLeft = hunk ? Number(hunk[1] ?? 1) : 0;
      newLeft = hunk ? Number(hunk[2] ?? 1) : 0;
      types.push("info");
      continue;
    }

    const isHeaderPair =
      line.startsWith("---") && (lines[i + 1] ?? "").startsWith("+++");
    const insideHunk = oldLeft > 0 || newLeft > 0;
    if (
      isHeaderPair &&
      // 手写的 diff 常与 @@ 声明的行数对不上，后面紧跟 @@ 时一定是文件头
      (!insideHunk || (lines[i + 2] ?? "").startsWith("@@"))
    ) {
      oldLeft = 0;
      newLeft = 0;
      types.push("info", "info");
      i++;
      continue;
    }

    if (line.startsWith("+")) {
      newLeft--;
      types.push("add");
    } else if (line.startsWith("-")) {
      oldLeft--;
      types.push("remove");
    } else {
      oldLeft--;
      newLeft--;
      types.push(undefined);
    }
  }

  return types;
}

/** 去掉首尾空行并统一换行符，保留首行缩进（缩进在 diff 与 Python 中都有意义） */
function trimBlankLines(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start].trim()) start++;
  while (end > start && !lines[end - 1].trim()) end--;
  return lines.slice(start, end).join("\n");
}

/** 将前景色以 alpha 叠加到背景色上，返回不透明 hex（用于 sticky 行号的 diff 背景色） */
function blendOnBg(
  bgHex: string,
  rgb: readonly [number, number, number],
  alpha: number,
): string {
  const h = bgHex.replace("#", "");
  const br = parseInt(h.slice(0, 2), 16);
  const bg = parseInt(h.slice(2, 4), 16);
  const bb = parseInt(h.slice(4, 6), 16);
  const r = Math.round(rgb[0] * alpha + br * (1 - alpha));
  const g = Math.round(rgb[1] * alpha + bg * (1 - alpha));
  const b = Math.round(rgb[2] * alpha + bb * (1 - alpha));
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

// ============================================
// 行高亮工具
// ============================================

/** 解析行高亮标记：支持行号数组或逗号分隔的范围字符串（行号从 1 开始） */
function parseHighlightLines(input: number[] | string): Set<number> {
  if (Array.isArray(input)) return new Set(input);
  const set = new Set<number>();
  for (const part of input.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const dashIdx = trimmed.indexOf("-");
    if (dashIdx > 0) {
      const start = Number(trimmed.slice(0, dashIdx));
      const end = Number(trimmed.slice(dashIdx + 1));
      if (!isNaN(start) && !isNaN(end)) {
        for (let i = start; i <= end; i++) set.add(i);
      }
    } else {
      const n = Number(trimmed);
      if (!isNaN(n)) set.add(n);
    }
  }
  return set;
}

// ============================================
// CodeBlock 组件
// ============================================

/**
 * 代码块显示模式
 * - "collapse": 展开/折叠模式，超出行数后显示渐变遮罩和展开按钮
 * - "scroll": 滚动模式，设置最大高度，超出部分纵向滚动
 * - "auto-height": 自适应高度模式，高度自动适配父容器，超出部分纵向滚动
 */
export type CodeBlockDisplayMode = "collapse" | "scroll" | "auto-height";

/** 展开过渡时长（毫秒） */
const EXPAND_DURATION = 320;

/** CodeBlock 的界面文案 */
export interface CodeBlockLabels {
  /** 折叠模式下展开按钮的文案，参数为代码总行数 */
  expand: (lineCount: number) => string;
  /** 展开后悬浮收起按钮的无障碍标签 */
  collapse: string;
}

/** CodeBlock 默认界面文案 */
export const DEFAULT_CODE_BLOCK_LABELS: CodeBlockLabels = {
  expand: (lineCount) => `展开全部 ${lineCount} 行`,
  collapse: "收起代码",
};

export interface CodeBlockProps {
  /** 代码内容，首尾空行会被去掉，首行缩进保留 */
  children: string;
  /**
   * 编程语言（用于语法高亮）
   *
   * 除 prism-react-renderer 内置语言外，另补充了 bash / shell、diff、scss、less、java、
   * ruby、php、csharp、dart、r、lua、dockerfile、toml、ini；vue / svelte 按 HTML 高亮
   */
  language?: string;
  /** 是否为深色模式（控制内置主题的浅色/深色变体选择，默认 true） */
  isDark?: boolean;
  /**
   * 内置配色主题名称（默认 "github"）
   *
   * 与 isDark 配合使用，自动选择对应的浅色/深色变体。
   * 可选值: "qiuvision" | "github" | "one" | "dracula" | "nord" | "vitesse" | "monokai"
   */
  colorTheme?: CodeBlockColorThemeName;
  /**
   * 自定义主题配置（优先级高于 colorTheme 和 isDark）
   *
   * - 传入 CodeBlockThemeConfig：完整配置（语法高亮 + UI 配色）
   * - 传入 PrismTheme：仅语法高亮，UI 配色自动从背景色推导
   */
  customTheme?: CodeBlockThemeConfig | PrismTheme;
  /**
   * 显示模式（溢出处理策略）
   * - "collapse": 展开/折叠模式，超出行数后显示渐变遮罩和展开按钮
   * - "scroll": 滚动模式，设置最大高度，超出部分纵向滚动
   * - "auto-height": 自适应高度模式，高度自动适配父容器，超出部分纵向滚动
   *
   * 不设置时代码块无高度限制，完整显示所有代码
   */
  displayMode?: CodeBlockDisplayMode;
  /** 折叠的行数阈值（displayMode="collapse" 时生效，默认 15 行） */
  maxLines?: number;
  /**
   * 最大高度（displayMode="scroll" 时生效）
   *
   * 支持 CSS 单位字符串（如 "400px"、"50vh"、"20rem"）或数字（单位为 px）
   *
   * 默认 "400px"
   */
  maxHeight?: string | number;
  /**
   * 控制左侧行号的显示策略
   *
   * - `true`（默认）：始终显示行号
   * - `false`：始终隐藏行号
   * - `number`（如 `5`）：代码行数 >= 该值时才显示行号，否则隐藏
   */
  showLineNumbers?: boolean | number;
  /** 是否在横向滚动时固定左侧行号列（sticky 效果），默认 true */
  stickyLineNumbers?: boolean;
  /** 是否在折叠后跳转时显示聚光灯阴影效果（displayMode="collapse" 时生效），默认 true */
  spotlightOnCollapse?: boolean;
  /**
   * 收起后代码块与滚动容器顶部保留的距离（displayMode="collapse" 时生效），
   * 用于避开固定导航栏，支持 CSS 单位字符串或数字（单位为 px），默认 96
   */
  collapseScrollOffset?: number | string;
  /** 是否隐藏容器周围的 box-shadow 阴影（默认 true） */
  noShadow?: boolean;
  /**
   * 是否启用 Diff 高亮模式
   *
   * 启用后自动识别代码行首的 `+` / `-` / `@@` 标记，
   * 以绿色（新增）、红色（删除）、蓝色（信息）背景高亮显示，
   * 并在行左侧显示彩色指示条。
   * 搭配 `language="diff"` 使用效果最佳。
   */
  diff?: boolean;
  /**
   * 需要高亮标记的行号（行号从 1 开始）
   *
   * 高亮行以淡蓝色背景显示（与 Diff 模式的 info 行类似），
   * 代码内容本身不附加任何特殊标记。
   *
   * - `number[]`：行号数组，如 `[1, 3, 5]`
   * - `string`：逗号分隔的行号或范围，如 `"1,3,5-10,15"`
   */
  highlightLines?: number[] | string;
  /** 界面文案（用于国际化），未传入的字段使用 `DEFAULT_CODE_BLOCK_LABELS` */
  labels?: Partial<CodeBlockLabels>;
  /** 额外的 CSS 类名 */
  className?: string;
}

/**
 * 通用代码块显示组件
 *
 * 特性:
 * - 基于 prism-react-renderer 的语法高亮
 * - **可定制配色主题**：7 套内置主题（各有浅/深色变体）+ 自定义主题支持
 * - 行号显示 + 横向滚动时行号 sticky 固定
 * - 三种显示模式（通过 displayMode 切换）：
 *   - "collapse"：超出行数自动折叠，渐变遮罩 + 展开/收起按钮 + 聚光灯动画
 *   - "scroll"：设置最大高度，超出部分纵向滚动，带滚动阴影指示器
 *   - "auto-height"：自适应父容器高度，超出部分纵向滚动（适用于 flex/grid 布局）
 * - **Diff 高亮模式**：自动识别 +/- 行首标记，绿色/红色背景 + 左侧彩色指示条
 * - **行高亮标记**：通过 highlightLines 指定行号，淡蓝色背景标记关键代码行
 * - 自带完整样式，可独立于 MarkdownRenderer 使用
 *
 * @example
 * ```tsx
 * // 使用内置主题
 * <CodeBlock language="typescript" colorTheme="github" isDark={isDark}>
 *   {code}
 * </CodeBlock>
 *
 * // 行高亮标记
 * <CodeBlock language="typescript" highlightLines="3,5,8-12">
 *   {code}
 * </CodeBlock>
 *
 * // Diff 高亮模式
 * <CodeBlock language="diff" isDark={isDark} diff>
 *   {diffCode}
 * </CodeBlock>
 * ```
 */
export function CodeBlock({
  children,
  language = "plaintext",
  isDark = true,
  colorTheme,
  customTheme,
  displayMode,
  maxLines = 15,
  maxHeight = "400px",
  showLineNumbers = true,
  stickyLineNumbers = true,
  spotlightOnCollapse = true,
  collapseScrollOffset = 96,
  noShadow = true,
  diff = false,
  highlightLines,
  labels: labelsProp,
  className = "",
}: CodeBlockProps) {
  const labels = { ...DEFAULT_CODE_BLOCK_LABELS, ...labelsProp };
  const code = useMemo(() => trimBlankLines(children), [children]);
  const rawLines = useMemo(() => code.split("\n"), [code]);
  const diffLineTypes = useMemo(
    () => (diff ? getDiffLineTypes(rawLines) : null),
    [diff, rawLines],
  );
  const lineCount = rawLines.length;
  const lineNumberDigits = String(Math.max(lineCount, 1)).length;
  const lineNumberWidth = `${Math.max(2, lineNumberDigits * 0.55 + 1.35)}rem`;

  // ---- 主题解析 + CSS 变量 ----
  const resolvedTheme = useMemo(
    () => resolveCodeBlockTheme(colorTheme, customTheme, isDark),
    [colorTheme, customTheme, isDark],
  );

  // ---- 行高亮解析 ----
  const highlightLineSet = useMemo(
    () => (highlightLines != null ? parseHighlightLines(highlightLines) : null),
    [highlightLines],
  );
  const hasHighlights = highlightLineSet != null && highlightLineSet.size > 0;

  const cssVars = useMemo(() => {
    const base = {
      ...themeVarsToCSSProperties(resolvedTheme.vars),
      "--cb-ln-width": lineNumberWidth,
    };
    if (!diff && !hasHighlights) return base;

    const bg = resolvedTheme.vars.bg;
    const d = isDark;
    const { add, remove, info } = DIFF_LINE_COLORS;
    const rgbaStr = (c: readonly number[], a: number) =>
      `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;

    return {
      ...base,
      ...(diff && {
        "--cb-diff-add-bg": rgbaStr(add, d ? 0.15 : 0.1),
        "--cb-diff-add-bg-solid": blendOnBg(bg, add, d ? 0.15 : 0.1),
        "--cb-diff-add-indicator": rgbaStr(add, d ? 0.6 : 0.5),
        "--cb-diff-remove-bg": rgbaStr(remove, d ? 0.15 : 0.1),
        "--cb-diff-remove-bg-solid": blendOnBg(bg, remove, d ? 0.15 : 0.1),
        "--cb-diff-remove-indicator": rgbaStr(remove, d ? 0.6 : 0.5),
        "--cb-diff-info-bg": rgbaStr(info, d ? 0.1 : 0.08),
        "--cb-diff-info-bg-solid": blendOnBg(bg, info, d ? 0.1 : 0.08),
        "--cb-diff-info-indicator": rgbaStr(info, d ? 0.4 : 0.35),
      }),
      ...(hasHighlights && {
        "--cb-hl-bg": rgbaStr(info, d ? 0.1 : 0.08),
        "--cb-hl-bg-solid": blendOnBg(bg, info, d ? 0.1 : 0.08),
        "--cb-hl-indicator": rgbaStr(info, d ? 0.5 : 0.45),
      }),
    };
  }, [resolvedTheme.vars, lineNumberWidth, diff, isDark, hasHighlights]);

  // ---- 模式判定 ----
  const effectiveMode: CodeBlockDisplayMode | null = displayMode ?? null;

  // ---- 行号显示策略 ----
  const lineNumbersVisible =
    showLineNumbers === true
      ? true
      : showLineNumbers === false
        ? false
        : lineCount >= showLineNumbers;

  // ---- Collapse 模式状态 ----
  const [isExpanded, setIsExpanded] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const expandFromHeightRef = useRef<number | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const COLLAPSE_BUFFER = 3;
  const shouldCollapse =
    effectiveMode === "collapse" && lineCount > maxLines + COLLAPSE_BUFFER;

  // ---- Scroll / Auto-height 模式状态 ----
  const isScrollable =
    effectiveMode === "scroll" || effectiveMode === "auto-height";
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const [scrollShadow, setScrollShadow] = useState({
    top: false,
    bottom: false,
  });

  // 解析 maxHeight（支持 number 和 string）
  const resolvedMaxHeight =
    typeof maxHeight === "number" ? `${maxHeight}px` : maxHeight;

  // 组件卸载时移除尚未结束的聚光灯监听
  useEffect(() => {
    return () => {
      cleanupRef.current?.();
    };
  }, []);

  // Scroll shadow 检测（scroll / auto-height 模式）
  useEffect(() => {
    if (!isScrollable) return;
    const el = scrollAreaRef.current?.querySelector<HTMLElement>(
      "[data-slot='scroll-area-viewport']",
    );
    if (!el) return;

    const update = () => {
      const { scrollTop, scrollHeight, clientHeight } = el;
      setScrollShadow({
        top: scrollTop > 2,
        bottom: scrollTop + clientHeight < scrollHeight - 2,
      });
    };

    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    const content = el.firstElementChild;
    if (content) ro.observe(content);

    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, [isScrollable, code]);

  // 展开：从折叠高度过渡到完整高度，动画结束后不留内联样式
  const handleExpand = useCallback(() => {
    expandFromHeightRef.current = contentRef.current?.offsetHeight ?? null;
    setIsExpanded(true);
  }, []);

  useLayoutEffect(() => {
    const el = contentRef.current;
    const from = expandFromHeightRef.current;
    expandFromHeightRef.current = null;
    if (!isExpanded || !el || from === null) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const animation = el.animate(
      [{ height: `${from}px` }, { height: `${el.offsetHeight}px` }],
      { duration: EXPAND_DURATION, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    return () => animation.cancel();
  }, [isExpanded]);

  // 收起：回到代码块开头 + 聚光灯强调动画（可配置）
  const handleCollapse = useCallback(() => {
    setIsExpanded(false);
    requestAnimationFrame(() => {
      const el = wrapperRef.current;
      if (!el) return;

      // nearest 只在代码块不完整可见时滚动，对页面和内部滚动容器都有效；
      // 顶部留白由 scroll-margin-top（collapseScrollOffset）控制
      el.scrollIntoView({ block: "nearest" });

      if (!spotlightOnCollapse) return;
      // 聚光灯效果：暗化代码块之外的页面内容，强调当前代码块位置
      cleanupRef.current?.();
      requestAnimationFrame(() => {
        const finish = () => {
          el.classList.remove("spotlight-highlight");
          el.removeEventListener("animationend", finish);
          cleanupRef.current = null;
        };
        el.classList.add("spotlight-highlight");
        el.addEventListener("animationend", finish);
        cleanupRef.current = finish;
      });
    });
  }, [spotlightOnCollapse]);

  const codeScrollAreaClass =
    effectiveMode === "auto-height"
      ? "code-block-scroll-area code-block-scroll-area-auto-height"
      : effectiveMode === "scroll"
        ? "code-block-scroll-area code-block-scroll-area-scroll"
        : "code-block-scroll-area";

  const codeScrollAreaStyle =
    effectiveMode === "scroll"
      ? ({
          "--cb-scroll-max-height": resolvedMaxHeight,
        } as React.CSSProperties)
      : undefined;

  // 语法高亮渲染
  const highlightedCode = (
    <Highlight theme={resolvedTheme.syntax} code={code} language={language}>
      {({
        className: hlClassName,
        style,
        tokens,
        getLineProps,
        getTokenProps,
      }) => (
        <pre className={hlClassName} style={style}>
          <ScrollArea
            ref={isScrollable ? scrollAreaRef : undefined}
            className={codeScrollAreaClass}
            style={codeScrollAreaStyle}
          >
            <code>
              {tokens.map((line, i) => (
                <div
                  key={i}
                  {...getLineProps({ line })}
                  data-diff={diffLineTypes?.[i]}
                  data-highlight={highlightLineSet?.has(i + 1) || undefined}
                >
                  <span className="line-number">{i + 1}</span>
                  <span className="line-content">
                    {line.map((token, key) => (
                      <span key={key} {...getTokenProps({ token })} />
                    ))}
                  </span>
                </div>
              ))}
            </code>
            <ScrollBar
              orientation="horizontal"
              className="code-block-scrollbar"
            />
          </ScrollArea>
        </pre>
      )}
    </Highlight>
  );

  const modeClass =
    effectiveMode === "auto-height"
      ? " auto-height-mode"
      : effectiveMode === "scroll"
        ? " scroll-mode"
        : "";
  const wrapperClass = `qiuye-code-block${diff ? " diff-mode" : ""}${lineNumbersVisible ? "" : " hide-line-numbers"}${stickyLineNumbers && lineNumbersVisible ? " sticky-line-numbers" : ""}${noShadow ? " no-shadow" : ""}${modeClass}${className ? ` ${className}` : ""}`;

  // ---- 普通模式（无显示模式，或 collapse 模式但行数不够触发折叠） ----
  if (!effectiveMode || (effectiveMode === "collapse" && !shouldCollapse)) {
    return (
      <div className={wrapperClass} style={cssVars as React.CSSProperties}>
        {highlightedCode}
        <CodeBlockStyles />
      </div>
    );
  }

  // ---- Collapse 展开/折叠模式 ----
  if (effectiveMode === "collapse" && shouldCollapse) {
    // 折叠高度计算：maxLines × 行高(0.875rem × 1.6 = 1.4rem)
    const collapsedMaxHeight = `${maxLines * 1.4}rem`;

    return (
      <div className={wrapperClass} style={cssVars as React.CSSProperties}>
        <div
          ref={wrapperRef}
          className={`collapsible-code-block ${isExpanded ? "is-expanded" : "is-collapsed"}`}
          style={{ scrollMarginTop: collapseScrollOffset }}
        >
          <div
            ref={contentRef}
            className="collapsible-code-content"
            style={
              !isExpanded
                ? { maxHeight: collapsedMaxHeight, overflow: "hidden" }
                : undefined
            }
          >
            {highlightedCode}
          </div>

          {/* 折叠状态：渐变遮罩 + 展开按钮 */}
          <AnimatePresence>
            {!isExpanded && (
              <motion.div
                key="collapsed"
                className="collapsible-code-overlay"
                initial={false}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
              >
                <button
                  type="button"
                  className="collapsible-code-btn"
                  onClick={handleExpand}
                >
                  <ChevronDown className="h-3.5 w-3.5 -ml-1" />
                  {labels.expand(lineCount)}
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          {/* 展开状态：悬浮在底部的圆形收起按钮 */}
          {isExpanded && (
            <button
              type="button"
              className="collapsible-code-collapse-btn"
              onClick={handleCollapse}
              aria-label={labels.collapse}
              title={labels.collapse}
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <CodeBlockStyles />
      </div>
    );
  }

  // ---- Scroll / Auto-height 滚动模式 ----
  if (isScrollable) {
    return (
      <div className={wrapperClass} style={cssVars as React.CSSProperties}>
        <div className="scrollable-code-block">
          <div className="scrollable-code-content">{highlightedCode}</div>
          {/* 滚动阴影指示器 - 提示上方/下方还有更多内容 */}
          <div
            className={`scroll-shadow scroll-shadow-top${scrollShadow.top ? " visible" : ""}`}
          />
          <div
            className={`scroll-shadow scroll-shadow-bottom${scrollShadow.bottom ? " visible" : ""}`}
          />
        </div>
        <CodeBlockStyles />
      </div>
    );
  }

  // Fallback
  return (
    <div className={wrapperClass} style={cssVars as React.CSSProperties}>
      {highlightedCode}
      <CodeBlockStyles />
    </div>
  );
}

// ============================================
// 样式组件（React 19 <style href precedence>：提升到 <head> 并按 href
// 去重，不依赖 Next.js styled-jsx，Vite 等环境同样可用）
// 所有配色通过 CSS 自定义属性（--cb-xxx）驱动，
// 无需 .dark 前缀重复，同一份 CSS 适配任意主题。
// ============================================

function CodeBlockStyles() {
  return (
    <style href="qiuye-code-block" precedence="default">{`
      /* ============================================
         代码块基础样式
         ============================================ */

      .qiuye-code-block pre {
        margin: 0;
        padding: 0;
        border-radius: 8px;
        overflow: hidden;
        font-size: 0.875rem;
        line-height: 1.6;
        box-shadow: 0 4px 12px var(--cb-shadow-lg);
        border: 1px solid var(--cb-border);
      }

      .qiuye-code-block .code-block-scroll-area {
        width: 100%;
        max-width: 100%;
        overflow: hidden;
        background: var(--cb-bg);
      }

      .qiuye-code-block
        .code-block-scroll-area
        [data-slot="scroll-area-viewport"] {
        overscroll-behavior-x: none;
      }

      .qiuye-code-block .code-block-scroll-area-scroll {
        max-height: var(--cb-scroll-max-height);
      }

      .qiuye-code-block
        .code-block-scroll-area-scroll
        [data-slot="scroll-area-viewport"] {
        max-height: var(--cb-scroll-max-height);
      }

      .qiuye-code-block .code-block-scroll-area-auto-height,
      .qiuye-code-block
        .code-block-scroll-area-auto-height
        [data-slot="scroll-area-viewport"] {
        height: 100%;
        min-height: 0;
      }

      .qiuye-code-block pre code {
        font-family:
          "Fira Code", "Monaco", "Menlo", "Ubuntu Mono", "Consolas",
          "source-code-pro", monospace;
        font-size: 0.875rem;
        line-height: 1.6;
        display: block;
        width: fit-content;
        min-width: 100%;
      }

      /* 代码行容器 */
      .qiuye-code-block pre code > div {
        position: relative;
        display: flex;
        align-items: flex-start;
        min-height: 1.6em;
        padding: 0 0.75rem 0 0;
        border-radius: 0;
      }
      
      .qiuye-code-block.hide-line-numbers pre code > div {
        position: relative;
        display: flex;
        align-items: flex-start;
        min-height: 1.6em;
        padding: 0 0.75rem;
        border-radius: 0;
      }

      /* 代码行悬停效果 */
      .qiuye-code-block pre code > div:hover {
        background-color: var(--cb-hover);
      }

      /* ============================================
         行号样式
         ============================================ */

      .qiuye-code-block .line-number {
        display: inline-flex;
        position: relative;
        justify-content: center;
        width: var(--cb-ln-width);
        min-width: var(--cb-ln-width);
        padding: 0;
        margin-right: 0.625rem;
        color: var(--cb-ln-color);
        font-variant-numeric: tabular-nums;
        text-align: center;
        user-select: none;
        border-right: 1px solid var(--cb-ln-border);
        flex-shrink: 0;
      }

      /* 行内容 */
      .qiuye-code-block .line-content {
        flex: 1;
        white-space: pre;
      }

      /* Prism 的 token 类型可能与全局工具类同名（如 Markdown 的 table）。 */
      .qiuye-code-block .line-content > span {
        display: inline;
      }

      /* ============================================
         响应式优化
         ============================================ */

      @media (max-width: 640px) {
        .qiuye-code-block pre {
          border-radius: 6px;
          font-size: 0.8rem;
          padding: 0;
        }

        .qiuye-code-block .line-number {
          margin-right: 0.5rem;
          font-size: 0.8rem;
        }

        .qiuye-code-block pre code {
          font-size: 0.8rem;
        }
      }

      /* ============================================
         滚动条美化 - shadcn/ui ScrollArea
         ============================================ */

      .qiuye-code-block [data-slot="scroll-area-scrollbar"] {
        z-index: 4;
        background: var(--cb-sb-track);
      }

      .qiuye-code-block [data-slot="scroll-area-thumb"] {
        background-color: var(--cb-sb-thumb);
        transition: background-color 0.2s ease;
      }

      .qiuye-code-block [data-slot="scroll-area-thumb"]:hover {
        background-color: var(--cb-sb-thumb-hover);
      }

      .qiuye-code-block [data-slot="scroll-area-corner"] {
        background: var(--cb-sb-track);
      }

      /* ============================================
         可折叠代码块样式
         ============================================ */

      /* 容器 - 接管 pre 的外层样式 */
      .qiuye-code-block .collapsible-code-block {
        position: relative;
        margin: 0;
        border-radius: 8px;
        box-shadow: 0 4px 12px var(--cb-shadow-lg);
        overflow: hidden;
        border: 1px solid var(--cb-border);
      }

      /* 展开时允许收起按钮突出边框 */
      .qiuye-code-block .collapsible-code-block.is-expanded {
        overflow: visible;
      }

      /* 内容区域接管圆角裁剪（展开时 block overflow: visible，由 content 裁剪背景） */
      .qiuye-code-block .collapsible-code-block .collapsible-code-content {
        overflow: hidden;
        border-radius: inherit;
      }

      /* 内部 pre 取消自身外层样式（由 wrapper 统一处理） */
      .qiuye-code-block .collapsible-code-block .collapsible-code-content pre {
        margin: 0;
        border: none;
        border-radius: 0;
        box-shadow: none;
      }

      /* 渐变遮罩层 */
      .qiuye-code-block .collapsible-code-overlay {
        position: absolute;
        bottom: 0;
        left: 0;
        right: 0;
        height: 80px;
        display: flex;
        align-items: flex-end;
        justify-content: center;
        padding-bottom: 12px;
        pointer-events: none;
        z-index: 1;
        background: linear-gradient(
          to bottom,
          rgba(var(--cb-bg-rgb), 0) 0%,
          rgba(var(--cb-bg-rgb), 0.7) 40%,
          rgba(var(--cb-bg-rgb), 0.95) 80%,
          rgba(var(--cb-bg-rgb), 1) 100%
        );
      }

      /* 展开按钮 */
      .qiuye-code-block .collapsible-code-btn {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 16px;
        border-radius: 999px;
        font-size: 0.75rem;
        font-weight: 500;
        cursor: pointer;
        pointer-events: all;
        transition: all 0.2s ease;
        font-family:
          "Inter",
          -apple-system,
          sans-serif;
        background: rgba(var(--cb-bg-rgb), 0.9);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        border: 1px solid var(--cb-btn-border);
        color: var(--cb-btn-text);
        box-shadow: 0 2px 8px var(--cb-shadow);
      }

      .qiuye-code-block .collapsible-code-btn:hover {
        color: var(--cb-btn-hover-text);
        border-color: var(--cb-btn-hover-border);
        box-shadow: 0 2px 12px var(--cb-shadow-lg);
      }

      /* 悬浮收起按钮 - 圆形，位于右下角 */
      .qiuye-code-block .collapsible-code-collapse-btn {
        position: absolute;
        bottom: 0;
        right: 0;
        transform: translate(-12px, -12px);
        z-index: 2;
        width: 32px;
        height: 32px;
        opacity: 0.85;
        padding: 0;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: all 0.2s ease;
        background: rgba(var(--cb-bg-rgb), 0.95);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        border: 1px solid var(--cb-btn-border);
        color: var(--cb-btn-text);
        box-shadow: 0 2px 8px var(--cb-shadow);
      }

      @starting-style {
        .qiuye-code-block .collapsible-code-collapse-btn {
          opacity: 0;
        }
      }

      .qiuye-code-block .collapsible-code-collapse-btn:hover {
        color: var(--cb-btn-hover-text);
        border-color: var(--cb-btn-hover-border);
        box-shadow: 0 2px 12px var(--cb-shadow-lg);
        opacity: 1;
      }

      /* 收起后聚光灯强调动画 —— 通过超大 box-shadow 暗化代码块之外的区域 */
      @keyframes code-block-spotlight {
        0% {
          box-shadow:
            0 4px 12px var(--cb-shadow-lg),
            0 0 0 9999px transparent;
        }
        15%,
        50% {
          box-shadow:
            0 4px 12px var(--cb-shadow-lg),
            0 0 0 9999px var(--cb-spotlight);
        }
        100% {
          box-shadow:
            0 4px 12px var(--cb-shadow-lg),
            0 0 0 9999px transparent;
        }
      }
      .qiuye-code-block .collapsible-code-block.spotlight-highlight {
        z-index: 30;
        animation: code-block-spotlight 1.4s ease-in-out;
      }

      /* 可折叠代码块 - 移动端响应式 */
      @media (max-width: 640px) {
        .qiuye-code-block .collapsible-code-block {
          border-radius: 6px;
        }
      }

      /* ============================================
         滚动模式 (scroll + auto-height) 代码块样式
         ============================================ */

      /* 容器 - 接管 pre 的外层样式（与 collapsible-code-block 类似） */
      .qiuye-code-block .scrollable-code-block {
        position: relative;
        margin: 0;
        border-radius: 8px;
        box-shadow: 0 4px 12px var(--cb-shadow-lg);
        overflow: hidden;
        border: 1px solid var(--cb-border);
        background: var(--cb-bg);
      }

      /* 内部可滚动区域 - 纵向 + 横向均可滚动 */
      .qiuye-code-block .scrollable-code-block .scrollable-code-content {
        min-width: 0;
      }

      /* 内部 pre 取消自身外层样式（由 wrapper 统一处理） */
      .qiuye-code-block .scrollable-code-block pre {
        margin: 0;
        border: none;
        border-radius: 0;
        box-shadow: none;
      }

      /* ---- 滚动阴影指示器 ---- */
      .qiuye-code-block .scroll-shadow {
        position: absolute;
        left: 0;
        right: 0;
        height: 24px;
        pointer-events: none;
        z-index: 2;
        opacity: 0;
        transition: opacity 0.25s ease;
      }

      .qiuye-code-block .scroll-shadow.visible {
        opacity: 1;
      }

      .qiuye-code-block .scroll-shadow-top {
        top: 0;
        background: linear-gradient(
          to bottom,
          rgba(var(--cb-bg-rgb), 0.75) 0%,
          transparent 100%
        );
        border-radius: 8px 8px 0 0;
      }

      .qiuye-code-block .scroll-shadow-bottom {
        bottom: 0;
        background: linear-gradient(
          to top,
          rgba(var(--cb-bg-rgb), 0.75) 0%,
          transparent 100%
        );
        border-radius: 0 0 8px 8px;
      }

      /* ---- Auto-height 模式 - 自适应父容器高度 ---- */
      .qiuye-code-block.auto-height-mode {
        height: 100%;
        display: flex;
        flex-direction: column;
      }

      .qiuye-code-block.auto-height-mode .scrollable-code-block {
        flex: 1;
        min-height: 0;
        margin: 0;
        display: flex;
        flex-direction: column;
      }

      .qiuye-code-block.auto-height-mode .scrollable-code-content {
        flex: 1;
        min-height: 0;
      }

      .qiuye-code-block.auto-height-mode .scrollable-code-content pre {
        height: 100%;
      }

      /* 滚动模式 - 移动端响应式 */
      @media (max-width: 640px) {
        .qiuye-code-block .scrollable-code-block {
          border-radius: 6px;
        }

        .qiuye-code-block .scroll-shadow-top {
          border-radius: 6px 6px 0 0;
        }

        .qiuye-code-block .scroll-shadow-bottom {
          border-radius: 0 0 6px 6px;
        }
      }

      /* ============================================
         Sticky 行号 - 横向滚动时固定左侧行号列
         ============================================ */

      .qiuye-code-block.sticky-line-numbers .line-number {
        position: sticky;
        left: 0;
        z-index: 1;
        background-color: var(--cb-bg);
      }

      .qiuye-code-block.sticky-line-numbers pre code > div:hover .line-number {
        background-color: var(--cb-hover-solid);
      }

      /* ============================================
         隐藏行号模式 - 不显示左侧行号列
         ============================================ */

      .qiuye-code-block.hide-line-numbers .line-number {
        display: none;
      }

      .qiuye-code-block.hide-line-numbers pre {
        padding-left: 0;
      }

      .qiuye-code-block.hide-line-numbers .collapsible-code-block pre,
      .qiuye-code-block.hide-line-numbers .scrollable-code-block pre {
        padding-left: 0;
      }

      /* ============================================
         No shadow 模式 - 隐藏容器阴影
         ============================================ */

      .qiuye-code-block.no-shadow pre,
      .qiuye-code-block.no-shadow .collapsible-code-block,
      .qiuye-code-block.no-shadow .scrollable-code-block {
        box-shadow: none;
      }

      /* ============================================
         Diff 高亮模式 —— 以行首 +/- 标记区分新增/删除行
         ============================================ */

      /* 新增行 - 绿色背景 + 左侧指示条 */
      .qiuye-code-block.diff-mode pre code > div[data-diff="add"] {
        background-color: var(--cb-diff-add-bg);
      }

      /* 删除行 - 红色背景 + 左侧指示条 */
      .qiuye-code-block.diff-mode pre code > div[data-diff="remove"] {
        background-color: var(--cb-diff-remove-bg);
      }

      /* 信息行（@@ / +++ / ---） - 蓝色背景 + 左侧指示条 */
      .qiuye-code-block.diff-mode pre code > div[data-diff="info"] {
        background-color: var(--cb-diff-info-bg);
      }

      /* Diff 行取消圆角（让连续同类行视觉合并） */
      .qiuye-code-block.diff-mode pre code > div[data-diff] {
        border-radius: 0;
      }

      .qiuye-code-block.diff-mode pre code > div[data-diff]::before,
      .qiuye-code-block pre code > div[data-highlight]::before {
        content: "";
        position: absolute;
        top: 0;
        bottom: 0;
        left: 0;
        z-index: 2;
        width: 3px;
        pointer-events: none;
      }

      .qiuye-code-block.diff-mode
        pre
        code
        > div[data-diff="add"]::before {
        background-color: var(--cb-diff-add-indicator);
      }

      .qiuye-code-block.diff-mode
        pre
        code
        > div[data-diff="remove"]::before {
        background-color: var(--cb-diff-remove-indicator);
      }

      .qiuye-code-block.diff-mode
        pre
        code
        > div[data-diff="info"]::before {
        background-color: var(--cb-diff-info-indicator);
      }

      /* Sticky 行号 —— diff 行使用对应的不透明混合色 */
      .qiuye-code-block.diff-mode.sticky-line-numbers
        pre
        code
        > div[data-diff="add"]
        .line-number {
        background-color: var(--cb-diff-add-bg-solid);
      }

      .qiuye-code-block.diff-mode.sticky-line-numbers
        pre
        code
        > div[data-diff="remove"]
        .line-number {
        background-color: var(--cb-diff-remove-bg-solid);
      }

      .qiuye-code-block.diff-mode.sticky-line-numbers
        pre
        code
        > div[data-diff="info"]
        .line-number {
        background-color: var(--cb-diff-info-bg-solid);
      }

      /* ============================================
         行高亮 —— 淡蓝色背景标记指定行（非 Diff 模式）
         ============================================ */

      .qiuye-code-block pre code > div[data-highlight] {
        background-color: var(--cb-hl-bg);
        border-radius: 0;
      }

      .qiuye-code-block pre code > div[data-highlight]::before {
        background-color: var(--cb-hl-indicator);
      }

      .qiuye-code-block.sticky-line-numbers
        pre
        code
        > div[data-diff]::before,
      .qiuye-code-block.sticky-line-numbers
        pre
        code
        > div[data-highlight]::before {
        content: none;
      }

      .qiuye-code-block.sticky-line-numbers
        pre
        code
        > div[data-diff]
        .line-number::before,
      .qiuye-code-block.sticky-line-numbers
        pre
        code
        > div[data-highlight]
        .line-number::before {
        content: "";
        position: absolute;
        top: 0;
        bottom: 0;
        left: 0;
        z-index: 2;
        width: 3px;
        pointer-events: none;
      }

      .qiuye-code-block.diff-mode.sticky-line-numbers
        pre
        code
        > div[data-diff="add"]
        .line-number::before {
        background-color: var(--cb-diff-add-indicator);
      }

      .qiuye-code-block.diff-mode.sticky-line-numbers
        pre
        code
        > div[data-diff="remove"]
        .line-number::before {
        background-color: var(--cb-diff-remove-indicator);
      }

      .qiuye-code-block.diff-mode.sticky-line-numbers
        pre
        code
        > div[data-diff="info"]
        .line-number::before {
        background-color: var(--cb-diff-info-indicator);
      }

      .qiuye-code-block.sticky-line-numbers
        pre
        code
        > div[data-highlight]
        .line-number::before {
        background-color: var(--cb-hl-indicator);
      }

      .qiuye-code-block pre code > div[data-highlight]:hover {
        background-color: var(--cb-hl-bg);
      }

      /* Sticky 行号 —— 高亮行使用对应的不透明混合色 */
      .qiuye-code-block.sticky-line-numbers
        pre
        code
        > div[data-highlight]
        .line-number {
        background-color: var(--cb-hl-bg-solid);
      }

      /* ============================================
         CodeBlockPanel 嵌入模式
         在 CodeBlockPanel 内部时，重置 CodeBlock 的
         外层装饰样式（margin / border / radius / shadow），
         由 Panel 统一控制外观。
         ============================================ */

      .code-block-panel-content .qiuye-code-block pre,
      .code-block-panel-content .qiuye-code-block .collapsible-code-block,
      .code-block-panel-content .qiuye-code-block .scrollable-code-block {
        margin: 0;
        border: none;
        border-radius: 0;
        box-shadow: none;
      }
    `}</style>
  );
}
