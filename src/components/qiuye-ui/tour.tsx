"use client";

import { useReducedMotionPreference } from '@/hooks/use-reduced-motion';

import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  AnimatePresence,
  LayoutGroup,
  motion,
  useIsPresent,
} from "motion/react";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DialogTransition, hasMovingFlow } from "./dialog-motion";

/** Tour 弹层相对目标元素的展示方向 */
export type TourPlacement = "top" | "right" | "bottom" | "left";

/** Tour 弹层在交叉轴上的对齐方式 */
export type TourAlign = "start" | "center" | "end";

/**
 * 步骤切换的方向
 * - `"next"` / `"previous"`：前进 / 后退，外部修改 `currentStep` 时按下标大小判断
 * - `"open"`：打开 Tour 时进入的第一个步骤
 */
export type TourStepDirection = "next" | "previous" | "open";

/** `beforeEnter` 的上下文 */
export interface TourBeforeEnterContext {
  /** 即将进入的步骤下标 */
  stepIndex: number;
  /** 切换前所在的步骤下标，打开 Tour 时为 `null` */
  previousStepIndex: number | null;
  /** 切换方向 */
  direction: TourStepDirection;
  /** 准备期间 Tour 被关闭、卸载或改去其他步骤时触发，可传给 `fetch` 等异步操作 */
  signal: AbortSignal;
}

/** `onStepChange` 的附加信息 */
export interface TourStepChangeDetails {
  /** 切换前所在的步骤下标 */
  previousStepIndex: number;
  /** 切换方向 */
  direction: "next" | "previous";
}

/** 单个 Tour 引导步骤的配置 */
export interface TourStep {
  /** 步骤唯一标识，不传时使用步骤下标生成稳定 fallback */
  id?: string;
  /**
   * 被引导的目标元素
   * - 传入 `string` 时使用 `document.querySelector` 查询，如 `"#sidebar"`
   * - 传入 `HTMLElement` 时直接作为目标
   * - 传入函数时每次测量都会重新执行，适合动态渲染目标
   *
   * 目标暂时不存在或被隐藏时会显示提示，出现后自动滚动并高亮
   */
  target: string | HTMLElement | (() => HTMLElement | null);
  /** Popover 标题 */
  title: React.ReactNode;
  /** Popover 正文内容 */
  content: React.ReactNode;
  /**
   * Popover 相对目标的优先展示方向
   * @default "bottom"
   */
  placement?: TourPlacement;
  /**
   * Popover 在交叉轴上的对齐方式
   * @default "center"
   */
  align?: TourAlign;
  /** Popover 与聚焦区域边缘的距离，单位 px */
  offset?: number;
  /** 目标元素外扩的聚焦区域内边距，单位 px */
  spotlightPadding?: number;
  /** 聚焦区域圆角，单位 px */
  spotlightRadius?: number;
  /** 当前步骤 Popover 的额外 className */
  popoverClassName?: string;
  /**
   * 进入步骤前的准备工作，例如切换 Tab、跳转路由、展开面板或加载数据
   *
   * 无论前进、后退、打开 Tour 还是外部修改 `currentStep`，进入该步骤前都会执行，
   * 因此只需声明“这一步需要页面处于什么状态”，不必分别处理上一步和下一步。
   *
   * - 返回 Promise 时会等待完成，期间停留在当前步骤，仍可跳过
   * - 完成后继续等待 `target` 出现并稳定，最长 `targetTimeout`
   * - 返回 `false`（或抛出错误）时不进入该步骤；若发生在打开 Tour 时则关闭 Tour
   *
   * 跨路由使用时，请把 Tour 放在不会随页面卸载的公共布局中
   */
  beforeEnter?: (
    context: TourBeforeEnterContext,
  ) => void | boolean | Promise<void | boolean>;
  /**
   * 进入步骤前等待 `target` 出现的最长时间，单位 ms，超时后仍会进入并显示提示
   * @default 配置了 `beforeEnter` 时为 3000，否则为 0（不等待）
   */
  targetTimeout?: number;
  /** 进入当前步骤后的回调。需要先改变页面再高亮目标时，请使用 `beforeEnter` */
  onEnter?: () => void;
  /** 离开当前步骤后的回调，在下一步骤的 `onEnter` 之前触发 */
  onLeave?: () => void;
}

/** 自定义 Tour 底部操作区时可使用的上下文 */
export interface TourRenderContext {
  /** 当前步骤配置 */
  step: TourStep;
  /** 当前步骤下标，从 0 开始 */
  stepIndex: number;
  /** 总步骤数 */
  totalSteps: number;
  /** 当前是否为第一步 */
  isFirstStep: boolean;
  /** 当前是否为最后一步 */
  isLastStep: boolean;
  /** 是否正在为目标步骤做准备，期间 `previous` / `next` 不响应 */
  isPreparing: boolean;
  /** 切换到上一步 */
  previous: () => void;
  /** 切换到下一步，最后一步会完成并关闭 */
  next: () => void;
  /** 跳过并关闭 Tour */
  skip: () => void;
  /** 完成并关闭 Tour */
  finish: () => void;
}

/** Tour 组件的属性 */
export interface TourProps {
  /** 引导步骤列表 */
  steps: TourStep[];
  /** 受控打开状态 */
  open?: boolean;
  /**
   * 非受控默认打开状态
   * @default false
   */
  defaultOpen?: boolean;
  /** 打开状态变化回调 */
  onOpenChange?: (open: boolean) => void;
  /** 受控当前步骤下标 */
  currentStep?: number;
  /**
   * 非受控默认步骤下标
   * @default 0
   */
  defaultStep?: number;
  /** 步骤变化回调，在 `beforeEnter` 完成后触发 */
  onStepChange?: (stepIndex: number, details: TourStepChangeDetails) => void;
  /** 点击完成或最后一步继续后的回调 */
  onFinish?: () => void;
  /** 点击跳过或按 Escape 关闭后的回调 */
  onSkip?: () => void;
  /**
   * 打开步骤时是否自动滚动目标元素到可视区域
   * @default true
   */
  scrollIntoView?: boolean;
  /**
   * 是否允许用户点击聚焦区域内的目标元素
   *
   * 开启后按 Tab 也能在弹层与目标元素之间切换
   * @default false
   */
  allowTargetInteraction?: boolean;
  /**
   * 点击遮罩层外部时是否跳过并关闭 Tour
   * @default false
   */
  maskClosable?: boolean;
  /**
   * 是否显示遮罩层
   * @default true
   */
  showMask?: boolean;
  /**
   * 顶层浮层 z-index
   * @default 80
   */
  zIndex?: number;
  /**
   * Popover 最大宽度，单位 px
   * @default 340
   */
  popoverWidth?: number;
  /** Animate measured natural dimensions without scaling the popover's text. */
  animateSize?: boolean;
  /**
   * 视口边缘安全距离，单位 px
   * @default 16
   */
  viewportPadding?: number;
  /** Popover 的额外 className */
  popoverClassName?: string;
  /** 聚焦区域的额外 className */
  spotlightClassName?: string;
  /** 自定义底部操作区 */
  renderFooter?: (context: TourRenderContext) => React.ReactNode;
  /** 界面文案（用于国际化），未传入的字段使用 `DEFAULT_TOUR_LABELS` */
  labels?: Partial<TourLabels>;
  /** 根浮层的额外 className */
  className?: string;
}

/** Tour 的界面文案 */
export interface TourLabels {
  /** 跳过按钮 */
  skip: string;
  /** 上一步按钮 */
  previous: string;
  /** 窄屏紧凑底栏中的上一步按钮 */
  previousCompact: string;
  /** 下一步按钮 */
  next: string;
  /** 最后一步的完成按钮 */
  done: string;
  /** 供屏幕阅读器播报的步骤进度，`current` 从 1 开始 */
  stepStatus: (current: number, total: number) => string;
  /** 当前步骤的目标元素不可见时的提示 */
  targetUnavailable: string;
  /** 供屏幕阅读器播报：正在为即将进入的步骤做准备 */
  preparing: string;
}

/** Tour 默认界面文案 */
export const DEFAULT_TOUR_LABELS: TourLabels = {
  skip: "跳过",
  previous: "上一步",
  previousCompact: "上一步",
  next: "下一步",
  done: "完成",
  stepStatus: (current, total) => `第 ${current} 步，共 ${total} 步`,
  targetUnavailable: "当前目标暂不可见，你仍然可以继续下一步或跳过引导。",
  preparing: "正在准备，请稍候",
};

interface TourRect {
  top: number;
  right: number;
  bottom: number;
  left: number;
  width: number;
  height: number;
}

interface ViewportSize {
  width: number;
  height: number;
}

interface PopoverSize {
  width: number;
  height: number;
}

interface PopoverPosition {
  top: number;
  left: number;
  width: number;
  placement: TourPlacement;
  arrowX: number;
  arrowY: number;
}

// 自动滚动期间保持旧视觉步骤，稳定后再提交新步骤并恢复 Motion layout 动画。
type TourScrollPhase = "idle" | "scrolling" | "settling";

interface PendingScrollStep {
  stepIndex: number;
  step: TourStep;
}

const DEFAULT_POPOVER_WIDTH = 340;
const DEFAULT_VIEWPORT_PADDING = 16;
const DEFAULT_SPOTLIGHT_PADDING = 8;
const DEFAULT_SPOTLIGHT_RADIUS = 12;
const DEFAULT_OFFSET = 14;
const DEFAULT_Z_INDEX = 80;
const DEFAULT_POPOVER_HEIGHT = 220;
const MIN_POPOVER_MAX_HEIGHT = 160;
const ARROW_SAFE_OFFSET = 18;
const SCROLL_STABLE_FRAME_COUNT = 3;
const SCROLL_STABLE_THRESHOLD = 0.5;
const SCROLL_MIN_SETTLE_DURATION = 220;
const SCROLL_NO_MOVEMENT_SETTLE_DURATION = 320;
const SCROLL_MAX_SETTLE_DURATION = 1600;
const DEFAULT_TARGET_TIMEOUT = 3000;
// 目标出现后等待入场动画结束的上限，避免一直在动的目标卡住引导
const TARGET_MAX_STABILIZE_DURATION = 600;
const TARGET_WATCH_INTERVAL = 100;
// 准备很快完成时不显示加载状态，避免闪烁
const PREPARING_INDICATOR_DELAY = 150;

const layoutTransition = {
  type: "spring" as const,
  duration: 0.5,
  bounce: 0,
};

const reducedTransition = {
  duration: 0.18,
  ease: "easeOut" as const,
};

const instantTransition = {
  duration: 0,
};

// 退场比入场短，且不沿用 layout 弹簧，关闭时干脆利落
const exitTransition = {
  duration: 0.16,
  ease: "easeIn" as const,
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

const getViewportSize = (): ViewportSize => {
  if (typeof window === "undefined") {
    return { width: 0, height: 0 };
  }

  return {
    width: window.visualViewport?.width ?? window.innerWidth,
    height: window.visualViewport?.height ?? window.innerHeight,
  };
};

const toTourRect = (rect: DOMRect): TourRect => ({
  top: rect.top,
  right: rect.right,
  bottom: rect.bottom,
  left: rect.left,
  width: rect.width,
  height: rect.height,
});

const expandRect = (
  rect: TourRect,
  padding: number,
  viewport: ViewportSize,
): TourRect => {
  const left = clamp(rect.left - padding, 0, viewport.width);
  const top = clamp(rect.top - padding, 0, viewport.height);
  const right = clamp(rect.right + padding, 0, viewport.width);
  const bottom = clamp(rect.bottom + padding, 0, viewport.height);

  return {
    top,
    right,
    bottom,
    left,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
};

const isRectWithinViewport = (
  rect: TourRect,
  viewport: ViewportSize,
  padding: number,
) =>
  rect.top >= padding &&
  rect.left >= padding &&
  rect.bottom <= viewport.height - padding &&
  rect.right <= viewport.width - padding;

const isTargetWithinVisibleBounds = (
  target: HTMLElement,
  rect: TourRect,
  viewport: ViewportSize,
  padding: number,
) => {
  if (!isRectWithinViewport(rect, viewport, padding)) return false;

  let ancestor = target.parentElement;
  while (ancestor && ancestor !== document.body) {
    const styles = window.getComputedStyle(ancestor);
    const clipsX = ["auto", "scroll", "hidden", "clip"].includes(
      styles.overflowX,
    );
    const clipsY = ["auto", "scroll", "hidden", "clip"].includes(
      styles.overflowY,
    );

    if (clipsX || clipsY) {
      const ancestorRect = ancestor.getBoundingClientRect();
      if (
        (clipsX &&
          (rect.left < ancestorRect.left || rect.right > ancestorRect.right)) ||
        (clipsY &&
          (rect.top < ancestorRect.top || rect.bottom > ancestorRect.bottom))
      ) {
        return false;
      }
    }

    ancestor = ancestor.parentElement;
  }

  return true;
};

const hasRectChanged = (
  previous: TourRect,
  next: TourRect,
  threshold: number,
) =>
  Math.abs(previous.top - next.top) > threshold ||
  Math.abs(previous.left - next.left) > threshold ||
  Math.abs(previous.width - next.width) > threshold ||
  Math.abs(previous.height - next.height) > threshold;

const isHTMLElement = (value: unknown): value is HTMLElement =>
  typeof HTMLElement !== "undefined" && value instanceof HTMLElement;

const resolveTarget = (
  target: TourStep["target"] | undefined,
): HTMLElement | null => {
  if (!target || typeof document === "undefined") return null;

  const element =
    typeof target === "string"
      ? document.querySelector<HTMLElement>(target)
      : typeof target === "function"
        ? target()
        : target;

  // 已卸载或 display: none 的元素没有布局盒，视为目标尚未出现
  return element?.isConnected && element.getClientRects().length > 0
    ? element
    : null;
};

const getTargetTimeout = (step: TourStep) =>
  step.targetTimeout ?? (step.beforeEnter ? DEFAULT_TARGET_TIMEOUT : 0);

/** 等待目标出现且位置稳定；超时、中止后同样会 resolve，由调用方决定后续 */
const waitForTarget = (
  getTarget: () => HTMLElement | null,
  timeout: number,
  signal: AbortSignal,
) =>
  new Promise<void>((resolve) => {
    const startedAt = performance.now();
    let foundAt: number | null = null;
    let previousTarget: HTMLElement | null = null;
    let previousRect: TourRect | null = null;
    let stableFrames = 0;

    const check = () => {
      if (signal.aborted) return resolve();

      const now = performance.now();
      const target = getTarget();
      const rect = target ? toTourRect(target.getBoundingClientRect()) : null;
      const isStable =
        target !== null &&
        target === previousTarget &&
        rect !== null &&
        previousRect !== null &&
        !hasRectChanged(previousRect, rect, SCROLL_STABLE_THRESHOLD);

      stableFrames = isStable ? stableFrames + 1 : 0;
      foundAt = target ? (foundAt ?? now) : null;
      previousTarget = target;
      previousRect = rect;

      if (
        stableFrames >= SCROLL_STABLE_FRAME_COUNT ||
        (foundAt !== null && now - foundAt >= TARGET_MAX_STABILIZE_DURATION) ||
        now - startedAt >= timeout
      ) {
        return resolve();
      }
      window.requestAnimationFrame(check);
    };

    window.requestAnimationFrame(check);
  });

const isEditableTarget = (target: EventTarget | null) => {
  if (!isHTMLElement(target)) return false;

  const tagName = target.tagName.toLowerCase();
  return (
    tagName === "input" ||
    tagName === "textarea" ||
    tagName === "select" ||
    target.isContentEditable
  );
};

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "audio[controls]",
  "video[controls]",
  "[contenteditable]:not([contenteditable='false'])",
  "[tabindex]",
].join(",");

/** 按 DOM 顺序收集容器内（可选包含容器自身）能用 Tab 到达的元素 */
const getTabbableElements = (container: HTMLElement, includeSelf = false) => {
  const elements = Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  );
  if (includeSelf && container.matches(FOCUSABLE_SELECTOR)) {
    elements.unshift(container);
  }

  return elements.filter(
    (element) =>
      element.tabIndex >= 0 &&
      element.getClientRects().length > 0 &&
      window.getComputedStyle(element).visibility !== "hidden" &&
      !element.closest("[inert]"),
  );
};

/** 事件目标到弹层之间，是否有能继续朝该方向滚动的容器 */
const canScrollWithin = (
  target: EventTarget | null,
  boundary: HTMLElement | null,
  deltaY: number | null,
) => {
  if (!boundary || !(target instanceof Node) || !boundary.contains(target)) {
    return false;
  }

  let element =
    target instanceof Element ? target : (target.parentElement ?? null);
  while (element && boundary.contains(element)) {
    const { overflowY } = window.getComputedStyle(element);
    const maxScroll = element.scrollHeight - element.clientHeight;
    if ((overflowY === "auto" || overflowY === "scroll") && maxScroll > 0) {
      // 触摸时方向未知，交给容器自身的 overscroll-contain 阻断滚动链
      if (deltaY === null) return true;
      if (deltaY < 0 && element.scrollTop > 0) return true;
      if (deltaY > 0 && element.scrollTop < maxScroll - 1) return true;
    }
    element = element.parentElement;
  }

  return false;
};

/** 浮层根节点：退场期间立即失活，避免遮罩继续拦截点击 */
function TourLayer({
  inactive,
  ...props
}: React.ComponentProps<typeof motion.div> & { inactive: boolean }) {
  const isPresent = useIsPresent();
  const disabled = inactive || !isPresent;

  return (
    <motion.div
      {...props}
      inert={disabled ? true : undefined}
      aria-hidden={disabled ? true : undefined}
    />
  );
}

const getStepKey = (step: TourStep | undefined, index: number) =>
  step?.id ?? `step-${index}`;

const getBestPlacement = (
  preferred: TourPlacement,
  rect: TourRect,
  popoverSize: PopoverSize,
  viewport: ViewportSize,
  offset: number,
  viewportPadding: number,
): TourPlacement => {
  const available = {
    top: rect.top - viewportPadding - offset,
    right: viewport.width - rect.right - viewportPadding - offset,
    bottom: viewport.height - rect.bottom - viewportPadding - offset,
    left: rect.left - viewportPadding - offset,
  };

  const required = {
    top: popoverSize.height,
    right: popoverSize.width,
    bottom: popoverSize.height,
    left: popoverSize.width,
  };

  if (available[preferred] >= required[preferred]) {
    return preferred;
  }

  const fallbackOrder: TourPlacement[] = [
    preferred,
    preferred === "top"
      ? "bottom"
      : preferred === "bottom"
        ? "top"
        : preferred === "left"
          ? "right"
          : "left",
    "bottom",
    "right",
    "top",
    "left",
  ];

  const uniqueOrder = Array.from(new Set(fallbackOrder));
  const fitting = uniqueOrder.find(
    (placement) => available[placement] >= required[placement],
  );

  if (fitting) return fitting;

  return (
    uniqueOrder.sort((a, b) => available[b] - available[a])[0] ?? preferred
  );
};

const getAlignedStart = (
  align: TourAlign,
  rectStart: number,
  rectSize: number,
  popoverSize: number,
) => {
  if (align === "start") return rectStart;
  if (align === "end") return rectStart + rectSize - popoverSize;
  return rectStart + rectSize / 2 - popoverSize / 2;
};

const getPopoverPosition = ({
  rect,
  popoverSize,
  viewport,
  preferredPlacement,
  align,
  offset,
  viewportPadding,
  popoverWidth,
}: {
  rect: TourRect | null;
  popoverSize: PopoverSize;
  viewport: ViewportSize;
  preferredPlacement: TourPlacement;
  align: TourAlign;
  offset: number;
  viewportPadding: number;
  popoverWidth: number;
}): PopoverPosition => {
  const width = Math.max(
    240,
    Math.min(popoverWidth, Math.max(240, viewport.width - viewportPadding * 2)),
  );
  const height = popoverSize.height || DEFAULT_POPOVER_HEIGHT;

  if (!rect || viewport.width === 0 || viewport.height === 0) {
    return {
      top: Math.max(viewportPadding, viewport.height / 2 - height / 2),
      left: Math.max(viewportPadding, viewport.width / 2 - width / 2),
      width,
      placement: "bottom",
      arrowX: width / 2,
      arrowY: 0,
    };
  }

  const size = { width, height };
  const placement = getBestPlacement(
    preferredPlacement,
    rect,
    size,
    viewport,
    offset,
    viewportPadding,
  );

  let left = 0;
  let top = 0;

  if (placement === "top") {
    top = rect.top - height - offset;
    left = getAlignedStart(align, rect.left, rect.width, width);
  } else if (placement === "bottom") {
    top = rect.bottom + offset;
    left = getAlignedStart(align, rect.left, rect.width, width);
  } else if (placement === "left") {
    top = getAlignedStart(align, rect.top, rect.height, height);
    left = rect.left - width - offset;
  } else {
    top = getAlignedStart(align, rect.top, rect.height, height);
    left = rect.right + offset;
  }

  const clampedLeft = clamp(
    left,
    viewportPadding,
    Math.max(viewportPadding, viewport.width - width - viewportPadding),
  );
  const clampedTop = clamp(
    top,
    viewportPadding,
    Math.max(viewportPadding, viewport.height - height - viewportPadding),
  );
  const targetCenterX = rect.left + rect.width / 2;
  const targetCenterY = rect.top + rect.height / 2;

  return {
    top: clampedTop,
    left: clampedLeft,
    width,
    placement,
    arrowX: clamp(
      targetCenterX - clampedLeft,
      ARROW_SAFE_OFFSET,
      width - ARROW_SAFE_OFFSET,
    ),
    arrowY: clamp(
      targetCenterY - clampedTop,
      ARROW_SAFE_OFFSET,
      height - ARROW_SAFE_OFFSET,
    ),
  };
};

const getArrowClassName = (placement: TourPlacement) => {
  if (placement === "top") {
    return "-bottom-1 left-[var(--tour-arrow-x)] -translate-x-1/2";
  }
  if (placement === "bottom") {
    return "-top-1 left-[var(--tour-arrow-x)] -translate-x-1/2";
  }
  if (placement === "left") {
    return "-right-1 top-[var(--tour-arrow-y)] -translate-y-1/2";
  }
  return "-left-1 top-[var(--tour-arrow-y)] -translate-y-1/2";
};

/**
 * Tour — 产品引导组件
 *
 * 用于按步骤高亮页面目标元素并展示说明弹层：
 * - 支持 `target` 选择器、标题、内容与 placement 配置
 * - 内置遮罩层、透明聚焦区域和步骤进度
 * - 聚焦区域与 Popover 使用 Motion `layoutId` 平滑迁移
 * - 支持上一步、下一步、跳过、完成、键盘退出与自动滚动定位
 * - 步骤可用 `beforeEnter` 先切换 Tab、跳转路由或加载数据，等目标出现后再高亮
 * - 弹层高度不超过视口，说明过长时在弹层内部滚动
 *
 * @example
 * ```tsx
 * <Tour
 *   open={open}
 *   onOpenChange={setOpen}
 *   steps={[
 *     {
 *       target: "#sidebar",
 *       title: "Navigation",
 *       content: "Browse your projects here.",
 *       placement: "right",
 *     },
 *     {
 *       target: "#billing",
 *       title: "Billing",
 *       content: "Manage your plan here.",
 *       beforeEnter: () => setTab("billing"),
 *     },
 *   ]}
 * />
 * ```
 */
export function Tour({
  steps,
  open,
  defaultOpen = false,
  onOpenChange,
  currentStep,
  defaultStep = 0,
  onStepChange,
  onFinish,
  onSkip,
  scrollIntoView = true,
  allowTargetInteraction = false,
  maskClosable = false,
  showMask = true,
  zIndex = DEFAULT_Z_INDEX,
  popoverWidth = DEFAULT_POPOVER_WIDTH,
  animateSize = false,
  viewportPadding = DEFAULT_VIEWPORT_PADDING,
  popoverClassName,
  spotlightClassName,
  renderFooter,
  labels: labelsProp,
  className,
}: TourProps) {
  const labels = { ...DEFAULT_TOUR_LABELS, ...labelsProp };
  const prefersReducedMotion = useReducedMotionPreference();
  const reactId = useId();
  const instanceId = useMemo(() => reactId.replace(/:/g, ""), [reactId]);
  const titleId = `${instanceId}-title`;
  const contentId = `${instanceId}-content`;

  const [mounted, setMounted] = useState(false);
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const [internalStep, setInternalStep] = useState(defaultStep);
  const [visualStepIndex, setVisualStepIndex] = useState(defaultStep);
  const [targetElement, setTargetElement] = useState<HTMLElement | null>(null);
  const [spotlightRect, setSpotlightRect] = useState<TourRect | null>(null);
  const [viewport, setViewport] = useState<ViewportSize>({
    width: 0,
    height: 0,
  });
  const [popoverSize, setPopoverSize] = useState<PopoverSize>({
    width: popoverWidth,
    height: DEFAULT_POPOVER_HEIGHT,
  });
  const [hasMeasured, setHasMeasured] = useState(false);
  const [scrollPhase, setScrollPhase] = useState<TourScrollPhase>("idle");
  // 已完成准备、可以定位目标的步骤；落后于 stepIndex 时继续展示旧步骤
  const [readyStepIndex, setReadyStepIndex] = useState<number | null>(null);
  const [preparingDirection, setPreparingDirection] =
    useState<TourStepDirection | null>(null);
  const [showPreparing, setShowPreparing] = useState(false);
  const [locateVersion, setLocateVersion] = useState(0);

  const popoverRef = useRef<HTMLDivElement | null>(null);
  const naturalPopoverRef = useRef<HTMLDivElement | null>(null);
  const [naturalPopoverSize, setNaturalPopoverSize] = useState<{ height: number; borderWidth: number; following: boolean } | null>(null);
  const measureFrameRef = useRef<number | null>(null);
  const scrollMonitorFrameRef = useRef<number | null>(null);
  const scrollRestoreFrameRef = useRef<number | null>(null);
  const scrollPhaseRef = useRef<TourScrollPhase>("idle");
  const pendingScrollStepRef = useRef<PendingScrollStep | null>(null);
  const scrollTargetRef = useRef<HTMLElement | null>(null);
  const scrollStartedAtRef = useRef(0);
  const scrollLastRectRef = useRef<TourRect | null>(null);
  const scrollStableFramesRef = useRef(0);
  const scrollHasMovedRef = useRef(false);
  const previousActiveElementRef = useRef<Element | null>(null);
  const lastEnteredStepRef = useRef<number | null>(null);
  const spotlightRectRef = useRef<TourRect | null>(null);
  const preparationRef = useRef<AbortController | null>(null);
  // 由 next / previous 提前准备好的步骤，步骤真正切换后不再重复执行 beforeEnter
  const preparedStepRef = useRef<number | null>(null);

  const isOpenControlled = open !== undefined;
  const isStepControlled = currentStep !== undefined;
  const resolvedOpen = open ?? internalOpen;
  const rawStepIndex = currentStep ?? internalStep;
  const maxStepIndex = Math.max(0, steps.length - 1);
  const stepIndex = clamp(rawStepIndex, 0, maxStepIndex);
  const requestedStep = steps[stepIndex];
  const clampedVisualStepIndex = clamp(visualStepIndex, 0, maxStepIndex);
  const activeStep = steps[clampedVisualStepIndex];
  const isFirstStep = clampedVisualStepIndex === 0;
  const isLastStep = clampedVisualStepIndex === steps.length - 1;
  const isRequestedFirstStep = stepIndex === 0;
  const isRequestedLastStep = stepIndex === steps.length - 1;
  const requestedStepKey = getStepKey(requestedStep, stepIndex);
  const stepKey = getStepKey(activeStep, clampedVisualStepIndex);
  const transition = prefersReducedMotion
    ? reducedTransition
    : layoutTransition;
  const positionTransition =
    scrollPhase === "idle"
      ? transition
      : { ...transition, layout: instantTransition };
  const contentTransition =
    scrollPhase === "idle"
      ? prefersReducedMotion
        ? reducedTransition
        : layoutTransition
      : instantTransition;

  const setOpenState = useCallback(
    (nextOpen: boolean) => {
      if (!isOpenControlled) {
        setInternalOpen(nextOpen);
      }
      onOpenChange?.(nextOpen);
    },
    [isOpenControlled, onOpenChange],
  );

  const setStepState = useCallback(
    (nextStep: number) => {
      const clampedStep = clamp(nextStep, 0, maxStepIndex);
      if (!isStepControlled) {
        setInternalStep(clampedStep);
      }
      onStepChange?.(clampedStep, {
        previousStepIndex: stepIndex,
        direction: clampedStep >= stepIndex ? "next" : "previous",
      });
    },
    [isStepControlled, maxStepIndex, onStepChange, stepIndex],
  );

  // 准备工作可能跨越多次渲染，完成时要读取最新的 props
  const latestRef = useRef({ steps, setOpenState, setStepState });
  useEffect(() => {
    latestRef.current = { steps, setOpenState, setStepState };
  });

  const cancelPreparation = useCallback(() => {
    if (!preparationRef.current) return;
    preparationRef.current.abort();
    preparationRef.current = null;
    setPreparingDirection(null);
  }, []);

  /** 执行 beforeEnter 并等待目标；无需准备的步骤会同步完成 */
  const prepareStep = useCallback(
    (
      nextStepIndex: number,
      previousStepIndex: number | null,
      direction: TourStepDirection,
      onSettled: (allowed: boolean) => void,
    ) => {
      cancelPreparation();
      preparedStepRef.current = null;

      const step = latestRef.current.steps[nextStepIndex];
      if (!step || (!step.beforeEnter && getTargetTimeout(step) <= 0)) {
        onSettled(true);
        return;
      }

      const controller = new AbortController();
      const { signal } = controller;
      preparationRef.current = controller;
      setPreparingDirection(direction);

      const run = async () => {
        // 推迟到微任务，严格模式下被立即清理的那次 effect 不会触发 beforeEnter
        await Promise.resolve();
        if (signal.aborted) return;

        let allowed = true;
        try {
          const result = await step.beforeEnter?.({
            stepIndex: nextStepIndex,
            previousStepIndex,
            direction,
            signal,
          });
          allowed = result !== false;
        } catch (error) {
          if (signal.aborted) return;
          console.error("[Tour] beforeEnter 执行失败，已停留在原步骤", error);
          allowed = false;
        }

        if (allowed && !signal.aborted) {
          await waitForTarget(
            () => resolveTarget(latestRef.current.steps[nextStepIndex]?.target),
            getTargetTimeout(step),
            signal,
          );
        }
        if (signal.aborted) return;

        preparationRef.current = null;
        setPreparingDirection(null);
        onSettled(allowed);
      };
      void run();
    },
    [cancelPreparation],
  );

  const navigate = useCallback(
    (nextStepIndex: number, direction: "next" | "previous") => {
      if (preparationRef.current) return;

      prepareStep(nextStepIndex, stepIndex, direction, (allowed) => {
        if (!allowed) return;
        preparedStepRef.current = nextStepIndex;
        latestRef.current.setStepState(nextStepIndex);
      });
    },
    [prepareStep, stepIndex],
  );

  const skip = useCallback(() => {
    onSkip?.();
    setOpenState(false);
  }, [onSkip, setOpenState]);

  const finish = useCallback(() => {
    onFinish?.();
    setOpenState(false);
  }, [onFinish, setOpenState]);

  const previous = useCallback(() => {
    if (isRequestedFirstStep) return;
    navigate(stepIndex - 1, "previous");
  }, [isRequestedFirstStep, navigate, stepIndex]);

  const next = useCallback(() => {
    if (isRequestedLastStep) {
      finish();
      return;
    }
    navigate(stepIndex + 1, "next");
  }, [finish, isRequestedLastStep, navigate, stepIndex]);

  const updateMeasurement = useCallback(
    (
      step: TourStep,
      nextTarget: HTMLElement | null,
      nextViewport: ViewportSize,
    ) => {
      // 准备下一步或滚动途中，旧目标可能已随页面切换卸载，保持原位直到新目标就绪
      if (
        !nextTarget &&
        (preparationRef.current || scrollPhaseRef.current === "scrolling")
      ) {
        return;
      }

      setViewport(nextViewport);
      setTargetElement(nextTarget);
      setHasMeasured(true);

      const nextRect = nextTarget
        ? expandRect(
            toTourRect(nextTarget.getBoundingClientRect()),
            step.spotlightPadding ?? DEFAULT_SPOTLIGHT_PADDING,
            nextViewport,
          )
        : null;
      spotlightRectRef.current = nextRect;
      setSpotlightRect(nextRect);
    },
    [],
  );

  const measure = useCallback(() => {
    if (!resolvedOpen || !activeStep) return;

    const nextViewport = getViewportSize();
    const nextTarget = resolveTarget(activeStep.target);
    updateMeasurement(activeStep, nextTarget, nextViewport);
  }, [activeStep, resolvedOpen, updateMeasurement]);

  const setScrollPhaseState = useCallback((nextPhase: TourScrollPhase) => {
    if (scrollPhaseRef.current === nextPhase) return;
    scrollPhaseRef.current = nextPhase;
    setScrollPhase(nextPhase);
  }, []);

  const cancelScrollTracking = useCallback(() => {
    if (scrollMonitorFrameRef.current !== null) {
      window.cancelAnimationFrame(scrollMonitorFrameRef.current);
      scrollMonitorFrameRef.current = null;
    }
    if (scrollRestoreFrameRef.current !== null) {
      window.cancelAnimationFrame(scrollRestoreFrameRef.current);
      scrollRestoreFrameRef.current = null;
    }

    pendingScrollStepRef.current = null;
    scrollTargetRef.current = null;
    scrollLastRectRef.current = null;
    scrollStableFramesRef.current = 0;
    scrollHasMovedRef.current = false;
  }, []);

  const finishScrollTracking = useCallback(() => {
    if (scrollPhaseRef.current !== "scrolling") return;

    const pendingStep = pendingScrollStepRef.current;
    if (!pendingStep) {
      setScrollPhaseState("idle");
      return;
    }

    if (scrollMonitorFrameRef.current !== null) {
      window.cancelAnimationFrame(scrollMonitorFrameRef.current);
      scrollMonitorFrameRef.current = null;
    }
    if (measureFrameRef.current !== null) {
      window.cancelAnimationFrame(measureFrameRef.current);
      measureFrameRef.current = null;
    }

    const nextViewport = getViewportSize();
    const nextTarget = resolveTarget(pendingStep.step.target);
    pendingScrollStepRef.current = null;
    scrollTargetRef.current = null;
    setScrollPhaseState("settling");
    setVisualStepIndex(pendingStep.stepIndex);
    updateMeasurement(pendingStep.step, nextTarget, nextViewport);

    scrollRestoreFrameRef.current = window.requestAnimationFrame(() => {
      scrollRestoreFrameRef.current = window.requestAnimationFrame(() => {
        scrollRestoreFrameRef.current = null;
        setScrollPhaseState("idle");
      });
    });
  }, [setScrollPhaseState, updateMeasurement]);

  const startScrollTracking = useCallback(
    (
      target: HTMLElement,
      initialRect: TourRect,
      pendingStep: PendingScrollStep,
    ) => {
      cancelScrollTracking();
      pendingScrollStepRef.current = pendingStep;
      scrollTargetRef.current = target;
      scrollStartedAtRef.current = performance.now();
      scrollLastRectRef.current = initialRect;

      // 使用目标矩形稳定帧判断滚动结束，兼容页面与嵌套滚动容器。
      const checkScrollSettled = (timestamp: number) => {
        if (
          scrollPhaseRef.current !== "scrolling" ||
          scrollTargetRef.current !== target
        ) {
          return;
        }

        const nextRect = toTourRect(target.getBoundingClientRect());
        const previousRect = scrollLastRectRef.current;
        const moved = previousRect
          ? hasRectChanged(previousRect, nextRect, SCROLL_STABLE_THRESHOLD)
          : false;

        if (moved) {
          scrollHasMovedRef.current = true;
          scrollStableFramesRef.current = 0;
        } else {
          scrollStableFramesRef.current += 1;
        }

        scrollLastRectRef.current = nextRect;

        const elapsed = timestamp - scrollStartedAtRef.current;
        const canSettleWithoutMovement =
          elapsed >= SCROLL_NO_MOVEMENT_SETTLE_DURATION;
        const hasStableFinalPosition =
          elapsed >= SCROLL_MIN_SETTLE_DURATION &&
          scrollStableFramesRef.current >= SCROLL_STABLE_FRAME_COUNT &&
          (scrollHasMovedRef.current || canSettleWithoutMovement);

        if (hasStableFinalPosition || elapsed >= SCROLL_MAX_SETTLE_DURATION) {
          finishScrollTracking();
          return;
        }

        scrollMonitorFrameRef.current =
          window.requestAnimationFrame(checkScrollSettled);
      };

      scrollMonitorFrameRef.current =
        window.requestAnimationFrame(checkScrollSettled);
    },
    [cancelScrollTracking, finishScrollTracking],
  );

  const scheduleMeasure = useCallback(() => {
    if (measureFrameRef.current !== null) {
      window.cancelAnimationFrame(measureFrameRef.current);
    }

    measureFrameRef.current = window.requestAnimationFrame(() => {
      measureFrameRef.current = null;
      measure();
    });
  }, [measure]);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!resolvedOpen && !isStepControlled) {
      setInternalStep(defaultStep);
    }
  }, [defaultStep, isStepControlled, resolvedOpen]);

  useEffect(() => {
    if (rawStepIndex !== stepIndex && !isStepControlled) {
      setInternalStep(stepIndex);
    }
  }, [isStepControlled, rawStepIndex, stepIndex]);

  useEffect(() => {
    if (!resolvedOpen) {
      cancelScrollTracking();
      setScrollPhaseState("idle");
      setVisualStepIndex(defaultStep);
      setTargetElement(null);
      spotlightRectRef.current = null;
      setSpotlightRect(null);
      setHasMeasured(false);
    }
  }, [
    cancelScrollTracking,
    defaultStep,
    resolvedOpen,
    setScrollPhaseState,
  ]);

  const hasSteps = steps.length > 0;
  const readyStepIndexRef = useRef<number | null>(null);

  // 只跟随打开状态与步骤下标：准备期间父组件重渲染、steps 重建都不应重新执行
  useEffect(() => {
    const markReady = (nextReadyStep: number | null) => {
      readyStepIndexRef.current = nextReadyStep;
      setReadyStepIndex(nextReadyStep);
    };

    if (!resolvedOpen || !hasSteps) {
      preparedStepRef.current = null;
      markReady(null);
      return;
    }

    if (preparedStepRef.current === stepIndex) {
      preparedStepRef.current = null;
      markReady(stepIndex);
      return cancelPreparation;
    }

    const previousStepIndex = readyStepIndexRef.current;
    const direction =
      previousStepIndex === null
        ? "open"
        : stepIndex >= previousStepIndex
          ? "next"
          : "previous";

    prepareStep(stepIndex, previousStepIndex, direction, (allowed) => {
      if (allowed) {
        markReady(stepIndex);
      } else if (previousStepIndex === null) {
        latestRef.current.setOpenState(false);
      } else {
        // 外部跳转被拒绝，通知外部回到原步骤
        preparedStepRef.current = previousStepIndex;
        latestRef.current.setStepState(previousStepIndex);
      }
    });

    return cancelPreparation;
  }, [cancelPreparation, hasSteps, prepareStep, resolvedOpen, stepIndex]);

  useEffect(() => {
    if (!preparingDirection) {
      setShowPreparing(false);
      return;
    }
    const timer = window.setTimeout(
      () => setShowPreparing(true),
      PREPARING_INDICATOR_DELAY,
    );
    return () => window.clearTimeout(timer);
  }, [preparingDirection]);

  useEffect(() => {
    if (!resolvedOpen || !requestedStep) return;
    if (readyStepIndex !== stepIndex || preparationRef.current) {
      // 滚动途中被外部跳转打断时恢复显示，准备期间停留在旧步骤
      if (preparationRef.current) setScrollPhaseState("idle");
      return;
    }

    let cancelled = false;
    cancelScrollTracking();

    const nextViewport = getViewportSize();
    const target = resolveTarget(requestedStep.target);
    const targetRect = target
      ? toTourRect(target.getBoundingClientRect())
      : null;
    const shouldAutoScroll = Boolean(
      target &&
      targetRect &&
      scrollIntoView &&
      !isTargetWithinVisibleBounds(
        target,
        targetRect,
        nextViewport,
        viewportPadding,
      ),
    );

    if (target && targetRect && shouldAutoScroll) {
      setScrollPhaseState("scrolling");

      measureFrameRef.current = window.requestAnimationFrame(() => {
        measureFrameRef.current = null;
        if (cancelled) return;

        target.scrollIntoView({
          block: "center",
          inline: "center",
          behavior: prefersReducedMotion ? "auto" : "smooth",
        });
        startScrollTracking(target, targetRect, {
          stepIndex,
          step: requestedStep,
        });
      });
    } else {
      setScrollPhaseState("idle");
      setVisualStepIndex(stepIndex);
      updateMeasurement(requestedStep, target, nextViewport);

      const frameOne = window.requestAnimationFrame(() => {
        const frameTwo = window.requestAnimationFrame(() => {
          if (!cancelled) {
            const refreshedViewport = getViewportSize();
            const refreshedTarget = resolveTarget(requestedStep.target);
            // onEnter 等同步操作刚渲染出目标时，重新走一遍包含滚动的定位流程
            if (!target && refreshedTarget) {
              setLocateVersion((version) => version + 1);
              return;
            }
            updateMeasurement(
              requestedStep,
              refreshedTarget,
              refreshedViewport,
            );
          }
        });

        measureFrameRef.current = frameTwo;
      });

      measureFrameRef.current = frameOne;
    }

    return () => {
      cancelled = true;
      cancelScrollTracking();
      if (measureFrameRef.current !== null) {
        window.cancelAnimationFrame(measureFrameRef.current);
        measureFrameRef.current = null;
      }
    };
  }, [
    cancelScrollTracking,
    locateVersion,
    prefersReducedMotion,
    readyStepIndex,
    requestedStep,
    requestedStepKey,
    resolvedOpen,
    scrollIntoView,
    setScrollPhaseState,
    startScrollTracking,
    stepIndex,
    updateMeasurement,
    viewportPadding,
  ]);

  // 目标的出现、替换、卸载以及页面内容变化引起的位移都不会触发 scroll / resize，定时核对
  useEffect(() => {
    if (
      !resolvedOpen ||
      !activeStep ||
      !hasMeasured ||
      scrollPhase !== "idle" ||
      preparingDirection ||
      readyStepIndex !== clampedVisualStepIndex
    ) {
      return;
    }

    let missingTicks = 0;
    let pendingTicks = 0;
    let previousRect: TourRect | null = null;

    const timer = window.setInterval(() => {
      const target = resolveTarget(activeStep.target);

      if (!target) {
        previousRect = null;
        pendingTicks = 0;
        missingTicks += 1;
        // 容忍目标重新挂载的瞬间，避免弹层来回跳动
        if (targetElement && missingTicks === 2) measure();
        return;
      }

      missingTicks = 0;
      const rect = toTourRect(target.getBoundingClientRect());
      if (targetElement) {
        const nextRect = expandRect(
          rect,
          activeStep.spotlightPadding ?? DEFAULT_SPOTLIGHT_PADDING,
          getViewportSize(),
        );
        if (
          target !== targetElement ||
          !spotlightRectRef.current ||
          hasRectChanged(
            spotlightRectRef.current,
            nextRect,
            SCROLL_STABLE_THRESHOLD,
          )
        ) {
          measure();
        }
        return;
      }

      // 目标迟到：位置稳定后重新定位，此时才会滚动到可视区域
      const isStable =
        previousRect !== null &&
        !hasRectChanged(previousRect, rect, SCROLL_STABLE_THRESHOLD);
      previousRect = rect;
      pendingTicks += 1;
      if (
        isStable ||
        pendingTicks * TARGET_WATCH_INTERVAL >= TARGET_MAX_STABILIZE_DURATION
      ) {
        setLocateVersion((version) => version + 1);
      }
    }, TARGET_WATCH_INTERVAL);

    return () => window.clearInterval(timer);
  }, [
    activeStep,
    clampedVisualStepIndex,
    hasMeasured,
    measure,
    preparingDirection,
    readyStepIndex,
    resolvedOpen,
    scrollPhase,
    targetElement,
  ]);

  useEffect(() => {
    if (!resolvedOpen) return;

    const handleScrollOrResize = () => {
      if (scrollPhaseRef.current === "settling") return;
      scheduleMeasure();
    };

    window.addEventListener("resize", handleScrollOrResize);
    window.addEventListener("scroll", handleScrollOrResize, true);
    window.visualViewport?.addEventListener("resize", handleScrollOrResize);
    window.visualViewport?.addEventListener("scroll", handleScrollOrResize);

    const observer =
      targetElement && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(handleScrollOrResize)
        : null;
    if (observer && targetElement) {
      observer.observe(targetElement);
    }

    return () => {
      window.removeEventListener("resize", handleScrollOrResize);
      window.removeEventListener("scroll", handleScrollOrResize, true);
      window.visualViewport?.removeEventListener(
        "resize",
        handleScrollOrResize,
      );
      window.visualViewport?.removeEventListener(
        "scroll",
        handleScrollOrResize,
      );
      observer?.disconnect();
    };
  }, [resolvedOpen, scheduleMeasure, targetElement]);

  useEffect(() => {
    return () => {
      cancelScrollTracking();
    };
  }, [cancelScrollTracking]);

  useEffect(() => {
    if (!resolvedOpen) return;

    // 锁住页面滚动，但放行弹层内部的长内容
    const preventScroll = (event: Event, deltaY: number | null) => {
      if (!event.cancelable) return;
      if (canScrollWithin(event.target, popoverRef.current, deltaY)) return;
      event.preventDefault();
    };
    const handleWheel = (event: WheelEvent) =>
      preventScroll(event, event.deltaY);
    const handleTouchMove = (event: TouchEvent) => preventScroll(event, null);

    window.addEventListener("wheel", handleWheel, { passive: false });
    window.addEventListener("touchmove", handleTouchMove, { passive: false });

    return () => {
      window.removeEventListener("wheel", handleWheel);
      window.removeEventListener("touchmove", handleTouchMove);
    };
  }, [resolvedOpen]);

  useEffect(() => {
    if (!resolvedOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return;

      if (event.key === "Escape") {
        event.preventDefault();
        skip();
        return;
      }

      if (scrollPhase !== "idle") return;

      if (event.key === "ArrowLeft") {
        event.preventDefault();
        previous();
        return;
      }

      if (event.key === "ArrowRight") {
        event.preventDefault();
        next();
      }
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [next, previous, resolvedOpen, scrollPhase, skip]);

  // 限制 Tab 范围：遮罩挡住了页面，焦点也不应跑到遮罩后面
  useEffect(() => {
    if (!resolvedOpen || !showMask) return;

    const handleTab = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.defaultPrevented) return;
      const popover = popoverRef.current;
      if (!popover) return;

      const popoverItems = getTabbableElements(popover);
      const targetItems =
        allowTargetInteraction && targetElement
          ? getTabbableElements(targetElement, true)
          : [];
      const items = [...popoverItems, ...targetItems];
      if (items.length === 0) {
        event.preventDefault();
        popover.focus({ preventScroll: true });
        return;
      }

      const activeElement = document.activeElement;
      const activeIndex = items.findIndex((item) => item === activeElement);
      const step = event.shiftKey ? -1 : 1;
      const nextIndex =
        activeIndex === -1
          ? event.shiftKey
            ? items.length - 1
            : 0
          : (activeIndex + step + items.length) % items.length;

      // 同一区域内交给浏览器处理，只接管首尾循环和区域之间的跳转
      const sameRegion =
        activeIndex !== -1 &&
        activeIndex < popoverItems.length === nextIndex < popoverItems.length;
      const wrapped = event.shiftKey
        ? nextIndex >= activeIndex
        : nextIndex <= activeIndex;
      if (sameRegion && !wrapped) return;

      event.preventDefault();
      items[nextIndex]?.focus({ preventScroll: true });
    };

    window.addEventListener("keydown", handleTab);
    return () => window.removeEventListener("keydown", handleTab);
  }, [allowTargetInteraction, resolvedOpen, showMask, targetElement]);

  useEffect(() => {
    if (!resolvedOpen) return;

    previousActiveElementRef.current = document.activeElement;

    return () => {
      const previousElement = previousActiveElementRef.current;
      if (isHTMLElement(previousElement)) {
        previousElement.focus({ preventScroll: true });
      }
      previousActiveElementRef.current = null;
    };
  }, [resolvedOpen]);

  useEffect(() => {
    if (!resolvedOpen || !hasMeasured || scrollPhase !== "idle") return;

    const focusFrame = window.requestAnimationFrame(() => {
      popoverRef.current?.focus({ preventScroll: true });
    });

    return () => window.cancelAnimationFrame(focusFrame);
  }, [hasMeasured, resolvedOpen, scrollPhase, stepKey]);

  useEffect(() => {
    if (!resolvedOpen || !requestedStep) {
      const previousStepIndex = lastEnteredStepRef.current;
      if (previousStepIndex !== null) {
        steps[previousStepIndex]?.onLeave?.();
      }
      lastEnteredStepRef.current = null;
      return;
    }

    if (readyStepIndex !== stepIndex) return;

    const previousStepIndex = lastEnteredStepRef.current;
    if (previousStepIndex === stepIndex) return;

    if (previousStepIndex !== null) {
      steps[previousStepIndex]?.onLeave?.();
    }

    requestedStep.onEnter?.();
    lastEnteredStepRef.current = stepIndex;
  }, [readyStepIndex, requestedStep, resolvedOpen, stepIndex, steps]);

  useEffect(() => {
    if (animateSize || !resolvedOpen || !popoverRef.current) return;

    const updateSize = () => {
      const popover = popoverRef.current;
      if (!popover) return;
      // 读取布局尺寸：getBoundingClientRect 会受 layout 动画的缩放影响，
      // 切换到更长的步骤时会量到旧高度，导致弹层超出视口
      setPopoverSize({
        width: popover.offsetWidth || popoverWidth,
        height: popover.offsetHeight || DEFAULT_POPOVER_HEIGHT,
      });
    };

    updateSize();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateSize);
    observer.observe(popoverRef.current);

    return () => observer.disconnect();
  }, [animateSize, popoverWidth, resolvedOpen, stepKey]);

  const preferredPlacement = activeStep?.placement ?? "bottom";
  const align = activeStep?.align ?? "center";
  const offset = activeStep?.offset ?? DEFAULT_OFFSET;
  const spotlightRadius =
    activeStep?.spotlightRadius ?? DEFAULT_SPOTLIGHT_RADIUS;
  const popoverPosition = useMemo(
    () =>
      getPopoverPosition({
        rect: spotlightRect,
        popoverSize,
        viewport,
        preferredPlacement,
        align,
        offset,
        viewportPadding,
        popoverWidth,
      }),
    [
      align,
      offset,
      popoverSize,
      popoverWidth,
      preferredPlacement,
      spotlightRect,
      viewport,
      viewportPadding,
    ],
  );
  const isCompactFooter = popoverPosition.width < 300;
  const measuredTransition = prefersReducedMotion || scrollPhase !== "idle"
    ? instantTransition : layoutTransition;

  // This layer stays at its final width and natural height while the outer
  // frame interpolates. Observing the frame would feed intermediate heights
  // back into both animation and collision placement on every frame.
  useLayoutEffect(() => {
    if (!animateSize || !resolvedOpen || !hasMeasured) return;
    const natural = naturalPopoverRef.current;
    const surface = popoverRef.current;
    if (!natural || !surface) return;
    const measure = () => {
      const style = getComputedStyle(surface);
      const borderWidth = (Number.parseFloat(style.borderLeftWidth) || 0) + (Number.parseFloat(style.borderRightWidth) || 0);
      const height = natural.offsetHeight + (Number.parseFloat(style.borderTopWidth) || 0) + (Number.parseFloat(style.borderBottomWidth) || 0);
      const following = hasMovingFlow(natural);
      setNaturalPopoverSize(previous => previous && Math.abs(previous.height - height) < 0.5 && previous.borderWidth === borderWidth && previous.following === following ? previous : { height, borderWidth, following });
      setPopoverSize(previous => Math.abs(previous.width - popoverPosition.width) < 0.5 && Math.abs(previous.height - height) < 0.5
        ? previous : { width: popoverPosition.width, height });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(natural);
    return () => observer.disconnect();
  }, [animateSize, resolvedOpen, hasMeasured, stepKey, popoverPosition.width, naturalPopoverSize?.borderWidth]);

  const renderContext: TourRenderContext | null = activeStep
    ? {
        step: activeStep,
        stepIndex: clampedVisualStepIndex,
        totalSteps: steps.length,
        isFirstStep,
        isLastStep,
        isPreparing: preparingDirection !== null,
        previous,
        next,
        skip,
        finish,
      }
    : null;

  const handleMaskClick = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (maskClosable) {
        skip();
      }
    },
    [maskClosable, skip],
  );

  const blockers = useMemo(() => {
    if (!spotlightRect || viewport.width === 0 || viewport.height === 0) {
      return [];
    }

    return [
      {
        key: "top",
        style: {
          top: 0,
          left: 0,
          width: viewport.width,
          height: spotlightRect.top,
        },
      },
      {
        key: "left",
        style: {
          top: spotlightRect.top,
          left: 0,
          width: spotlightRect.left,
          height: spotlightRect.height,
        },
      },
      {
        key: "right",
        style: {
          top: spotlightRect.top,
          left: spotlightRect.right,
          width: Math.max(0, viewport.width - spotlightRect.right),
          height: spotlightRect.height,
        },
      },
      {
        key: "bottom",
        style: {
          top: spotlightRect.bottom,
          left: 0,
          width: viewport.width,
          height: Math.max(0, viewport.height - spotlightRect.bottom),
        },
      },
    ];
  }, [spotlightRect, viewport]);

  if (!mounted) return null;

  const isActive = resolvedOpen && steps.length > 0 && Boolean(activeStep);
  const missingTarget = hasMeasured && !targetElement;
  const shouldRenderSpotlight = Boolean(showMask && spotlightRect);
  const shouldRenderMaskBlockers = Boolean(
    showMask && spotlightRect && scrollPhase === "idle",
  );
  const shouldRenderTargetBlocker =
    Boolean(showMask && spotlightRect && scrollPhase === "idle") &&
    !allowTargetInteraction;

  return createPortal(
    <AnimatePresence>
      {isActive && activeStep && (
        <TourLayer
          key="tour-root"
          className={cn("fixed inset-0 pointer-events-none", className)}
          style={{ zIndex }}
          inactive={scrollPhase !== "idle"}
          initial={{ opacity: 0 }}
          animate={{ opacity: scrollPhase === "idle" ? 1 : 0 }}
          exit={{ opacity: 0, transition: exitTransition }}
          transition={
            prefersReducedMotion ? reducedTransition : { duration: 0.2 }
          }
        >
          <LayoutGroup id={`${instanceId}-layout`}>
            {showMask && !hasMeasured && showPreparing && (
              <motion.div
                className="pointer-events-auto fixed inset-0 flex items-center justify-center bg-[rgba(2,6,23,0.58)] dark:bg-[rgba(0,0,0,0.68)]"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.2 }}
                onClick={handleMaskClick}
              >
                <Loader2 aria-hidden className="size-5 animate-spin text-white" />
                <span role="status" className="sr-only">
                  {labels.preparing}
                </span>
              </motion.div>
            )}

            {shouldRenderMaskBlockers &&
              blockers.map((blocker) => (
                <div
                  key={blocker.key}
                  className="fixed pointer-events-auto"
                  style={blocker.style}
                  onClick={handleMaskClick}
                />
              ))}

            {shouldRenderTargetBlocker && (
              <div
                className="fixed pointer-events-auto"
                style={{
                  top: spotlightRect?.top,
                  left: spotlightRect?.left,
                  width: spotlightRect?.width,
                  height: spotlightRect?.height,
                }}
                onClick={handleMaskClick}
              />
            )}

            {shouldRenderSpotlight && spotlightRect && (
              <motion.div
                layout
                layoutId={`${instanceId}-spotlight`}
                className={cn(
                  "fixed pointer-events-none border border-white/70 ring-1 ring-primary/50",
                  "shadow-[0_0_0_9999px_rgba(2,6,23,0.58)] dark:shadow-[0_0_0_9999px_rgba(0,0,0,0.68)]",
                  "transition-[background-color,border-color] duration-200",
                  spotlightClassName,
                  // 等待较久时合上聚焦区域，页面已切走，原位置不再对应旧目标
                  showPreparing &&
                    "border-transparent bg-[rgba(2,6,23,0.58)] ring-0 transition-[background-color,border-color,border-radius] dark:bg-[rgba(0,0,0,0.68)]",
                )}
                style={{
                  top: spotlightRect.top,
                  left: spotlightRect.left,
                  width: spotlightRect.width,
                  height: spotlightRect.height,
                  // 圆角边缘的抗锯齿会与外侧遮罩叠出亮线，合上时收为直角
                  borderRadius: showPreparing ? 0 : spotlightRadius,
                }}
                transition={positionTransition}
              />
            )}

            {hasMeasured && (
              <motion.div
                ref={popoverRef}
                tabIndex={-1}
                role="dialog"
                aria-modal={showMask && !allowTargetInteraction}
                aria-labelledby={titleId}
                aria-describedby={contentId}
                aria-busy={preparingDirection !== null || undefined}
                layout={!animateSize}
                layoutId={animateSize ? undefined : `${instanceId}-popover`}
                data-tour-measured-size={animateSize || undefined}
                className={cn(
                  "fixed pointer-events-auto flex flex-col outline-none",
                  "rounded-lg border border-border/80 bg-popover text-popover-foreground shadow-2xl",
                  "focus-visible:ring-2 focus-visible:ring-primary/45 focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                  popoverClassName,
                  activeStep.popoverClassName,
                  animateSize && "w-[var(--tour-width)]",
                )}
                style={
                  {
                    ...(animateSize ? { "--tour-width": `${popoverPosition.width}px` } : {
                      top: popoverPosition.top,
                      left: popoverPosition.left,
                      width: popoverPosition.width,
                    }),
                    maxHeight: Math.max(
                      MIN_POPOVER_MAX_HEIGHT,
                      viewport.height - viewportPadding * 2,
                    ),
                    "--tour-arrow-x": `${popoverPosition.arrowX}px`,
                    "--tour-arrow-y": `${popoverPosition.arrowY}px`,
                  } as React.CSSProperties & Partial<Record<`--${string}`, string>>
                }
                initial={
                  animateSize
                    ? { opacity: 0, y: prefersReducedMotion ? 0 : 4, top: popoverPosition.top, left: popoverPosition.left, width: popoverPosition.width }
                    : prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96, y: 6 }
                }
                animate={animateSize ? {
                  opacity: 1, y: 0, top: popoverPosition.top, left: popoverPosition.left,
                  width: popoverPosition.width, height: naturalPopoverSize?.height ?? "auto",
                } : { opacity: 1, scale: 1, y: 0 }}
                exit={
                  animateSize
                    ? { opacity: 0, y: prefersReducedMotion ? 0 : 4, transition: prefersReducedMotion ? instantTransition : exitTransition }
                    : prefersReducedMotion
                    ? { opacity: 0, transition: exitTransition }
                    : {
                        opacity: 0,
                        scale: 0.98,
                        y: 4,
                        transition: exitTransition,
                      }
                }
                transition={animateSize ? {
                  top: naturalPopoverSize?.following ? instantTransition : measuredTransition, left: measuredTransition, width: measuredTransition, height: naturalPopoverSize?.following ? instantTransition : measuredTransition,
                  opacity: prefersReducedMotion ? instantTransition : reducedTransition,
                  y: prefersReducedMotion ? instantTransition : reducedTransition,
                } : positionTransition}
              >
                {spotlightRect && (
                  <span
                    aria-hidden
                    className={cn(
                      "absolute z-0 size-3 rotate-45 border-border/80 bg-popover",
                      popoverPosition.placement === "top" && "border-r border-b",
                      popoverPosition.placement === "bottom" &&
                        "border-l border-t",
                      popoverPosition.placement === "left" && "border-t border-r",
                      popoverPosition.placement === "right" &&
                        "border-b border-l",
                      getArrowClassName(popoverPosition.placement),
                    )}
                  />
                )}

                {/* animateSize: the frame clips while its height moves; the content keeps its final width and natural height. */}
                <div className={animateSize ? "h-full overflow-hidden rounded-[inherit]" : "contents"}>
                <motion.div
                  ref={naturalPopoverRef}
                  data-tour-natural-size={animateSize || undefined}
                  layout={!animateSize}
                  className={cn(
                    "relative z-10 flex min-h-0 flex-col",
                    isCompactFooter ? "gap-3 p-3" : "gap-4 p-4",
                  )}
                  style={animateSize ? {
                    width: Math.max(0, popoverPosition.width - (naturalPopoverSize?.borderWidth ?? 0)),
                    maxHeight: Math.max(MIN_POPOVER_MAX_HEIGHT, viewport.height - viewportPadding * 2) - (naturalPopoverSize?.borderWidth ?? 0),
                  } : undefined}
                  transition={positionTransition}
                >
                  <motion.div
                    layout={animateSize ? "position" : true}
                    className="flex shrink-0 items-start justify-between gap-3"
                    transition={positionTransition}
                  >
                    <div className="min-w-0 space-y-1">
                      <h2
                        id={titleId}
                        className="text-sm font-semibold leading-6 text-popover-foreground"
                      >
                        {activeStep.title}
                      </h2>
                      <div className="sr-only" aria-live="polite">
                        {labels.stepStatus(
                          clampedVisualStepIndex + 1,
                          steps.length,
                        )}
                        {showPreparing && ` ${labels.preparing}`}
                      </div>
                    </div>
                    <Badge
                      variant="outline"
                      className="shrink-0 rounded-md px-2 py-0.5 font-mono text-[11px]"
                    >
                      {clampedVisualStepIndex + 1} / {steps.length}
                    </Badge>
                  </motion.div>

                  <motion.div
                    layout={!animateSize}
                    layoutScroll
                    className="relative min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain"
                    transition={positionTransition}
                  >
                    {animateSize ? <DialogTransition transitionKey={stepKey}>
                      <div id={contentId} className="text-sm leading-6 text-muted-foreground">
                        {activeStep.content}
                        {missingTarget && <p className="mt-2 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
                          {labels.targetUnavailable}
                        </p>}
                      </div>
                    </DialogTransition> : <AnimatePresence mode="popLayout" initial={false}>
                      <motion.div
                        layout
                        key={stepKey}
                        id={contentId}
                        className="text-sm leading-6 text-muted-foreground"
                        initial={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, y: 4 }
                        }
                        animate={{ opacity: 1, y: 0 }}
                        exit={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, y: -4 }
                        }
                        transition={
                          contentTransition
                        }
                      >
                        {activeStep.content}
                        {missingTarget && (
                          <p className="mt-2 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
                            {labels.targetUnavailable}
                          </p>
                        )}
                      </motion.div>
                    </AnimatePresence>}
                  </motion.div>

                  {renderFooter && renderContext ? (
                    <motion.div
                      layout={animateSize ? "position" : false}
                      transition={measuredTransition}
                      className={cn(
                        "shrink-0",
                        isCompactFooter ? "space-y-3" : "space-y-4",
                      )}
                    >
                      {renderFooter(renderContext)}
                    </motion.div>
                  ) : (
                    <motion.div
                      layout
                      className={cn(
                        "flex shrink-0 items-center justify-between pt-1",
                        isCompactFooter ? "gap-1.5" : "flex-wrap gap-2",
                      )}
                      transition={positionTransition}
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className={cn(
                          "h-7 cursor-pointer px-2 text-muted-foreground",
                          isCompactFooter && "text-xs",
                        )}
                        onClick={skip}
                      >
                        {labels.skip}
                      </Button>

                      <div
                        className={cn(
                          "flex items-center",
                          isCompactFooter ? "gap-1.5" : "gap-2",
                        )}
                      >
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className={cn(
                            "h-7 cursor-pointer aria-disabled:cursor-default aria-disabled:opacity-60",
                            isCompactFooter
                              ? "gap-1 pl-1.5 pr-2.5 text-xs has-[>svg]:pl-1.5 has-[>svg]:pr-2.5"
                              : "gap-1.5 pl-2 pr-3 has-[>svg]:pl-2 has-[>svg]:pr-3",
                          )}
                          disabled={isFirstStep}
                          aria-disabled={showPreparing || undefined}
                          onClick={previous}
                        >
                          {showPreparing &&
                          preparingDirection === "previous" ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <ChevronLeft className="size-3.5" />
                          )}
                          {isCompactFooter
                            ? labels.previousCompact
                            : labels.previous}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          className={cn(
                            "h-7 cursor-pointer aria-disabled:cursor-default aria-disabled:opacity-60",
                            isCompactFooter && "text-xs",
                            isLastStep
                              ? isCompactFooter
                                ? "px-2.5"
                                : "px-3.5"
                              : isCompactFooter
                                ? "gap-1 pl-2.5 pr-1.5 has-[>svg]:pl-2.5 has-[>svg]:pr-1.5"
                                : "gap-1.5 pl-3 pr-2 has-[>svg]:pl-3 has-[>svg]:pr-2",
                          )}
                          aria-disabled={showPreparing || undefined}
                          onClick={next}
                        >
                          {isLastStep ? labels.done : labels.next}
                          {!isLastStep &&
                            (showPreparing && preparingDirection === "next" ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <ChevronRight className="size-3.5" />
                            ))}
                        </Button>
                      </div>
                    </motion.div>
                  )}
                </motion.div>
                </div>
              </motion.div>
            )}
          </LayoutGroup>
        </TourLayer>
      )}
    </AnimatePresence>,
    document.body,
  );
}
