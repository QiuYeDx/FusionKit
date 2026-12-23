"use client";

import { memo } from "react";
import { CodeBlock, CodeBlockPanel } from "@/components/qiuye-ui/code-block";
import type { MarkdownCodeBlockOptions } from "./markdown-types";
import type { MarkdownRendererLabels } from "./markdown-labels";

interface MarkdownCodeBlockProps
  extends Omit<MarkdownCodeBlockOptions, "mermaidShowShadow"> {
  /** 代码原文 */
  code: string;
  language: string;
  filename?: string;
  /** 外层面板的 className */
  className?: string;
  isDark: boolean;
  highlightLines?: React.ComponentProps<typeof CodeBlock>["highlightLines"];
  showLineNumbers?: React.ComponentProps<typeof CodeBlock>["showLineNumbers"];
  labels: MarkdownRendererLabels;
}

/**
 * MarkdownCodeBlock — Markdown 中的代码围栏
 *
 * 流式输出时每次更新都会重新渲染全文，而语法高亮是其中最重的部分，
 * 因此用 memo 跳过内容没有变化的代码块。
 */
export const MarkdownCodeBlock = memo(function MarkdownCodeBlock({
  code,
  language,
  filename,
  className,
  isDark,
  colorTheme,
  labels,
  ...codeBlockProps
}: MarkdownCodeBlockProps) {
  return (
    <CodeBlockPanel
      className={className}
      filename={filename}
      language={language}
      code={code}
      isDark={isDark}
      colorTheme={colorTheme}
      labels={labels.codeBlockPanel}
    >
      <CodeBlock
        language={language}
        isDark={isDark}
        colorTheme={colorTheme}
        noShadow
        labels={labels.codeBlock}
        {...codeBlockProps}
      >
        {code}
      </CodeBlock>
    </CodeBlockPanel>
  );
});
