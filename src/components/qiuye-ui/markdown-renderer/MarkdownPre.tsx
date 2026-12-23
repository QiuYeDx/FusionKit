"use client";

import { Children, cloneElement, isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";

const LANGUAGE_CLASS_RE = /(?:^|\s)language-[^\s]+/;

interface CodeElementProps {
  /** react-markdown 传给自定义组件的 hast 节点 */
  node?: { tagName?: string };
  className?: string;
  children?: ReactNode;
}

/**
 * MarkdownPre — 代码围栏的外层
 *
 * 代码面板由 `code` 组件渲染，这里不输出 `<pre>`，只补上语言标记。
 * 没写语言的围栏和缩进代码块不带 `language-xxx` 类名，在 `code` 中无法与行内代码区分，
 * 只有在 `pre` 这一层才能确定它是代码块，因此统一标记为 `language-plaintext`。
 */
export function MarkdownPre({ children }: { children?: ReactNode }) {
  return (
    <>
      {Children.map(children, (child) => {
        if (!isValidElement(child)) return child;
        const code = child as ReactElement<CodeElementProps>;
        const className = code.props.className ?? "";
        if (
          code.props.node?.tagName !== "code" ||
          LANGUAGE_CLASS_RE.test(className)
        ) {
          return code;
        }
        return cloneElement(code, {
          className: `${className} language-plaintext`.trim(),
        });
      })}
    </>
  );
}
