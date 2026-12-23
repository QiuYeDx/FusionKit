"use client";

import { createContext, useContext, type CSSProperties } from "react";

/**
 * MarkdownRenderer 根节点上的主题变量（`--qv-md-*`）。
 * 通过 portal 渲染到 body 的内容脱离了根节点，需要自行带上这些变量。
 */
export const MarkdownThemeStyleContext = createContext<
  CSSProperties | undefined
>(undefined);

/** 读取当前 MarkdownRenderer 的主题变量，在 MarkdownRenderer 之外使用时为 undefined */
export function useMarkdownThemeStyle(): CSSProperties | undefined {
  return useContext(MarkdownThemeStyleContext);
}
