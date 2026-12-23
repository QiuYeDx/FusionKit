"use client";

import { useEffect } from "react";

const DEFAULT_BLOCKED_KEYS = [
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
];

const defaultIgnoreTarget = (target: EventTarget | null) => {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tagName = target.tagName.toLowerCase();
  return (
    tagName === "input" ||
    tagName === "textarea" ||
    tagName === "select" ||
    target.isContentEditable
  );
};

interface UsePreventScrollOptions {
  enabled?: boolean;
  blockedKeys?: string[];
  ignoreTarget?: (target: EventTarget | null) => boolean;
  preventWheel?: boolean;
  preventTouchMove?: boolean;
  preventKeyboard?: boolean;
  onKeyDown?: (event: KeyboardEvent) => void;
}

export function usePreventScroll({
  enabled = true,
  blockedKeys = DEFAULT_BLOCKED_KEYS,
  ignoreTarget = defaultIgnoreTarget,
  preventWheel = true,
  preventTouchMove = true,
  preventKeyboard = true,
  onKeyDown,
}: UsePreventScrollOptions = {}) {
  useEffect(() => {
    if (!enabled) return;

    // 只拦截事件不会改变 body 样式，全局平滑滚动（如 Lenis）无法得知页面已锁定，
    // 剩余惯性会继续推动背景。用计数标记通知它，嵌套使用时不会提前解锁
    if (preventWheel) {
      const count = Number(document.body.dataset.smoothScrollLocked || 0);
      document.body.dataset.smoothScrollLocked = String(count + 1);
    }

    const preventScroll = (event: Event) => {
      if (event.cancelable) {
        event.preventDefault();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      onKeyDown?.(event);
      if (ignoreTarget(event.target)) return;
      if (blockedKeys.includes(event.key)) {
        event.preventDefault();
      }
    };

    if (preventKeyboard) {
      window.addEventListener("keydown", handleKeyDown, { passive: false });
    }
    if (preventWheel) {
      window.addEventListener("wheel", preventScroll, { passive: false });
    }
    if (preventTouchMove) {
      window.addEventListener("touchmove", preventScroll, { passive: false });
    }

    return () => {
      if (preventWheel) {
        const count = Number(document.body.dataset.smoothScrollLocked || 0) - 1;
        if (count > 0) {
          document.body.dataset.smoothScrollLocked = String(count);
        } else {
          delete document.body.dataset.smoothScrollLocked;
        }
      }
      if (preventKeyboard) {
        window.removeEventListener("keydown", handleKeyDown);
      }
      if (preventWheel) {
        window.removeEventListener("wheel", preventScroll);
      }
      if (preventTouchMove) {
        window.removeEventListener("touchmove", preventScroll);
      }
    };
  }, [
    enabled,
    blockedKeys,
    ignoreTarget,
    preventKeyboard,
    preventWheel,
    preventTouchMove,
    onKeyDown,
  ]);
}
