"use client";

import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";
import {
  animate,
  useMotionValue,
  useReducedMotion,
  type MotionValue,
} from "motion/react";

type Point = { x: number; y: number };
/** 相对于区域中心的位移与缩放 */
export type ZoomPanTransform = { x: number; y: number; scale: number };
type Transform = ZoomPanTransform;

/** 移动超过该距离（px）才算拖动，否则视为点按 */
const DRAG_THRESHOLD = 6;
/** 两次点按的最大间隔（ms）与距离（px），满足时视为双击 */
const DOUBLE_TAP_INTERVAL = 280;
const DOUBLE_TAP_DISTANCE = 32;
/** 滚轮单次最大位移，避免不同浏览器、不同鼠标的滚动量差异过大 */
const MAX_WHEEL_DELTA = 120;
const MAX_PINCH_WHEEL_DELTA = 25;
const WHEEL_SENSITIVITY = 0.002;
/** 触控板捏合在 Chrome / Firefox 中表现为带 ctrlKey 的滚轮事件 */
const PINCH_WHEEL_SENSITIVITY = 0.01;
/** 位移量不小于该值时视为鼠标滚轮的一格，用短过渡代替瞬间跳变 */
const WHEEL_STEP_DELTA = 50;
/** `loose` 边界下，内容至少保留在画面中的宽度 */
const LOOSE_VISIBLE_SIZE = 96;
/** 下滑关闭：位移（px）或松手速度（px/s）任意一项达到即关闭 */
const DISMISS_DISTANCE = 110;
const DISMISS_VELOCITY = 600;
/** 下滑关闭的进度按该距离归一化 */
const DISMISS_RANGE = 320;
const KEYBOARD_PAN_STEP = 60;

const IDENTITY: Transform = { x: 0, y: 0, scale: 1 };

const SETTLE_TRANSITION = {
  type: "spring",
  bounce: 0,
  duration: 0.35,
} as const;
const WHEEL_TRANSITION = { duration: 0.14, ease: "easeOut" } as const;

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

/** 超出边界的位移逐渐变“重”，不会无限拖远 */
const rubberBand = (value: number, limit: number, size: number) => {
  const overflow = Math.abs(value) - limit;
  if (overflow <= 0) return value;
  const eased = (overflow * size * 0.4) / (size + overflow * 0.4);
  return Math.sign(value) * (limit + eased);
};

/** 缩放超出范围时同样带阻尼 */
const rubberBandScale = (scale: number, min: number, max: number) => {
  if (scale < min) return min * Math.pow(scale / min, 0.4);
  if (scale > max) return max * Math.pow(scale / max, 0.3);
  return scale;
};

const isInteractiveTarget = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest("button, a, input, select, textarea, [data-zoom-pan-ignore]") !==
    null;

type ZoomPanTransition =
  | typeof SETTLE_TRANSITION
  | typeof WHEEL_TRANSITION
  | { duration: number; ease: [number, number, number, number] };

/** 未放大时的左右滑动，由使用方决定如何移动内容与切换 */
export interface HorizontalSwipeHandlers {
  /** 滑动过程中，`deltaX` 为相对起点的位移（px） */
  onMove: (deltaX: number) => void;
  /** 松手或手势中断；中断时 `cancelled` 为 true，应回到原位 */
  onEnd: (info: {
    deltaX: number;
    /** 松手速度（px/s） */
    velocityX: number;
    cancelled: boolean;
  }) => void;
}

export interface UseZoomPanOptions {
  /** 接收手势的区域。它的中心就是变换的原点，内容需要在其中居中 */
  surfaceRef: RefObject<HTMLElement | null>;
  /** 被缩放的内容，用未缩放时的布局尺寸计算边界 */
  contentRef: RefObject<HTMLElement | SVGElement | null>;
  /** 是否响应手势，关闭后会停止正在进行的手势 */
  enabled?: boolean;
  /** 挂载时的初始变换，用于入场动画；之后的变化会被忽略 */
  initialTransform?: ZoomPanTransform;
  minScale?: number;
  maxScale?: number;
  /**
   * 拖动边界：
   * - `cover`：内容没有铺满画面的方向不能拖动，铺满后只能拖到边缘
   * - `loose`：任意倍数都可以拖动，但始终保留一部分内容在画面中
   * @default "cover"
   */
  boundary?: "cover" | "loose";
  /**
   * 双击 / 双指轻点时放大到的倍数，再次双击还原；不传则不响应双击。
   * 传入 `onTap` 时鼠标双击不生效，避免单击需要等待
   */
  doubleTapScale?: number;
  /** 点按（没有拖动）时触发，`onContent` 表示是否点在内容上 */
  onTap?: (info: { onContent: boolean }) => void;
  /** 未放大时用手指向下滑动并松手后触发；不传则不响应下滑 */
  onSwipeDismiss?: () => void;
  /** 未放大时左右拖动触发；不传则不响应 */
  horizontalSwipe?: HorizontalSwipeHandlers;
}

export interface ZoomPanControls {
  /** 相对于区域中心的位移，绑定到内容的 `x` / `y`，`transform-origin` 须为中心 */
  x: MotionValue<number>;
  y: MotionValue<number>;
  scale: MotionValue<number>;
  /** 下滑关闭的进度，0..1 */
  dismissProgress: MotionValue<number>;
  /** 以画面中心为基准缩放 */
  zoomBy: (factor: number) => void;
  /** 恢复到 1 倍并居中 */
  reset: () => void;
  /** 过渡到指定变换，用于入场与退场；减弱动态效果时立即到位 */
  animateTo: (
    transform: ZoomPanTransform,
    transition: { duration: number; ease: [number, number, number, number] },
  ) => Promise<void>;
  /** 键盘操作：`+` / `-` 缩放，`0` 还原，方向键平移；返回是否已处理 */
  handleKey: (event: { key: string; ctrlKey: boolean; metaKey: boolean }) => boolean;
}

/**
 * 全屏查看类界面共用的缩放与平移：滚轮、触控板捏合、双指捏合、拖动惯性、
 * 边界回弹、双击缩放、下滑关闭与键盘操作。
 *
 * 位移与缩放写入 MotionValue，手势过程中不触发 React 渲染。
 */
export function useZoomPan({
  surfaceRef,
  contentRef,
  enabled = true,
  initialTransform = IDENTITY,
  minScale = 1,
  maxScale = 4,
  boundary = "cover",
  doubleTapScale,
  onTap,
  onSwipeDismiss,
  horizontalSwipe,
}: UseZoomPanOptions): ZoomPanControls {
  const x = useMotionValue(initialTransform.x);
  const y = useMotionValue(initialTransform.y);
  const scale = useMotionValue(initialTransform.scale);
  const dismissProgress = useMotionValue(0);
  const reduceMotion = useReducedMotion() ?? false;

  const animationsRef = useRef<Array<{ stop: () => void }>>([]);
  // 过渡进行中的终点。连续滚动时要基于终点继续计算，而不是中途的数值
  const targetRef = useRef<Transform | null>(null);

  const callbacksRef = useRef({ onTap, onSwipeDismiss, horizontalSwipe });
  useEffect(() => {
    callbacksRef.current = { onTap, onSwipeDismiss, horizontalSwipe };
  });

  const stop = useCallback(() => {
    animationsRef.current.forEach((animation) => animation.stop());
    animationsRef.current = [];
    targetRef.current = null;
  }, []);

  useEffect(() => stop, [stop]);

  const getLimits = useCallback(
    (nextScale: number) => {
      const surface = surfaceRef.current;
      const content = contentRef.current;
      if (!surface || !content) return { x: 0, y: 0 };
      // offsetWidth 不受 transform 影响；SVG 没有该属性，用当前尺寸除以倍数还原
      let width: number;
      let height: number;
      if (content instanceof HTMLElement) {
        width = content.offsetWidth;
        height = content.offsetHeight;
      } else {
        const rect = content.getBoundingClientRect();
        width = rect.width / scale.get();
        height = rect.height / scale.get();
      }
      const limit = (viewport: number, size: number) => {
        const scaled = size * nextScale;
        if (boundary === "loose") {
          const visible = Math.min(LOOSE_VISIBLE_SIZE, scaled / 2);
          return (viewport + scaled) / 2 - visible;
        }
        return Math.max(0, (scaled - viewport) / 2);
      };
      return {
        x: limit(surface.clientWidth, width),
        y: limit(surface.clientHeight, height),
      };
    },
    [boundary, contentRef, scale, surfaceRef],
  );

  const settle = useCallback(
    async (next: Transform, transition: ZoomPanTransition | null) => {
      stop();
      if (reduceMotion || !transition) {
        x.set(next.x);
        y.set(next.y);
        scale.set(next.scale);
        dismissProgress.set(0);
        return;
      }
      targetRef.current = next;
      const animations = [
        animate(x, next.x, transition),
        animate(y, next.y, transition),
        animate(scale, next.scale, transition),
        animate(dismissProgress, 0, transition),
      ];
      animationsRef.current = animations;
      await Promise.all(animations);
      if (animationsRef.current === animations) targetRef.current = null;
    },
    [dismissProgress, reduceMotion, scale, stop, x, y],
  );

  /** 以 anchor（相对区域中心）为基准缩放，缩放前后该点下的内容保持不动 */
  const zoomAt = useCallback(
    (
      anchor: Point,
      resolveScale: (current: number) => number,
      transition: ZoomPanTransition | null,
    ) => {
      const from = targetRef.current ?? {
        x: x.get(),
        y: y.get(),
        scale: scale.get(),
      };
      const nextScale = clamp(resolveScale(from.scale), minScale, maxScale);
      if (Math.abs(nextScale - from.scale) < 0.0001) return;
      const ratio = nextScale / from.scale;
      const limits = getLimits(nextScale);
      void settle(
        {
          x: clamp(anchor.x - (anchor.x - from.x) * ratio, -limits.x, limits.x),
          y: clamp(anchor.y - (anchor.y - from.y) * ratio, -limits.y, limits.y),
          scale: nextScale,
        },
        transition,
      );
    },
    [getLimits, maxScale, minScale, scale, settle, x, y],
  );

  const zoomBy = useCallback(
    (factor: number) =>
      zoomAt({ x: 0, y: 0 }, (current) => current * factor, SETTLE_TRANSITION),
    [zoomAt],
  );

  const reset = useCallback(
    () => void settle(IDENTITY, SETTLE_TRANSITION),
    [settle],
  );

  const handleKey = useCallback<ZoomPanControls["handleKey"]>(
    (event) => {
      // 保留浏览器自身的缩放快捷键
      if (event.ctrlKey || event.metaKey) return false;
      const panBy = (deltaX: number, deltaY: number) => {
        const from = targetRef.current ?? {
          x: x.get(),
          y: y.get(),
          scale: scale.get(),
        };
        const limits = getLimits(from.scale);
        void settle(
          {
            x: clamp(from.x + deltaX, -limits.x, limits.x),
            y: clamp(from.y + deltaY, -limits.y, limits.y),
            scale: from.scale,
          },
          SETTLE_TRANSITION,
        );
      };
      switch (event.key) {
        case "+":
        case "=":
          zoomBy(1.4);
          return true;
        case "-":
        case "_":
          zoomBy(1 / 1.4);
          return true;
        case "0":
          reset();
          return true;
        case "ArrowLeft":
          panBy(KEYBOARD_PAN_STEP, 0);
          return true;
        case "ArrowRight":
          panBy(-KEYBOARD_PAN_STEP, 0);
          return true;
        case "ArrowUp":
          panBy(0, KEYBOARD_PAN_STEP);
          return true;
        case "ArrowDown":
          panBy(0, -KEYBOARD_PAN_STEP);
          return true;
        default:
          return false;
      }
    },
    [getLimits, reset, scale, settle, x, y, zoomBy],
  );

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!enabled || !surface) return;

    const pointers = new Map<number, Point>();
    let mode:
      | "idle"
      | "pending"
      | "pan"
      | "pinch"
      | "dismiss"
      | "swipe"
      | "ignore" = "idle";
    let start: Point = { x: 0, y: 0 };
    let origin: Transform = { x: 0, y: 0, scale: 1 };
    let pinchDistance = 1;
    let samples: Array<Point & { time: number }> = [];
    // 一次按下到抬起之间是否发生过拖动或捏合，用于区分随后的 click。
    // 初始为 true：滑动切换会在 pointerup 时更换接收手势的内容，紧随其后的 click 不属于新的内容
    let moved = true;
    let pressedOnContent = false;
    let pointerType = "mouse";
    let lastTap: (Point & { time: number }) | null = null;
    let tapTimer = 0;
    let gestureScale = 1;

    const toLocal = (clientX: number, clientY: number): Point => {
      const rect = surface.getBoundingClientRect();
      return {
        x: clientX - rect.left - rect.width / 2,
        y: clientY - rect.top - rect.height / 2,
      };
    };
    const readTransform = (): Transform => ({
      x: x.get(),
      y: y.get(),
      scale: scale.get(),
    });
    const setDragging = (dragging: boolean) => {
      surface.toggleAttribute("data-dragging", dragging);
    };
    const endSwipe = (cancelled: boolean) => {
      callbacksRef.current.horizontalSwipe?.onEnd({
        deltaX: (samples[samples.length - 1]?.x ?? start.x) - start.x,
        velocityX: cancelled ? 0 : getVelocity().x,
        cancelled,
      });
    };
    const beginPinch = () => {
      if (mode === "swipe") endSwipe(true);
      const [a, b] = [...pointers.values()];
      mode = "pinch";
      moved = true;
      start = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      pinchDistance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      origin = readTransform();
      dismissProgress.set(0);
    };
    const beginPan = (point: Point) => {
      mode = "pan";
      start = point;
      origin = readTransform();
      samples = [{ ...point, time: performance.now() }];
      setDragging(true);
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || isInteractiveTarget(event.target)) return;
      if (pointers.size >= 2) return;
      const point = toLocal(event.clientX, event.clientY);
      if (pointers.size === 0) {
        moved = false;
        pointerType = event.pointerType;
        pressedOnContent =
          event.target instanceof Node &&
          (contentRef.current?.contains(event.target) ?? false);
      }
      pointers.set(event.pointerId, point);
      surface.setPointerCapture(event.pointerId);
      stop();
      if (pointers.size === 2) {
        beginPinch();
      } else {
        mode = "pending";
        start = point;
      }
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (!pointers.has(event.pointerId)) return;
      const point = toLocal(event.clientX, event.clientY);
      pointers.set(event.pointerId, point);

      if (mode === "pending") {
        const deltaX = point.x - start.x;
        const deltaY = point.y - start.y;
        if (Math.hypot(deltaX, deltaY) < DRAG_THRESHOLD) return;
        moved = true;
        if (boundary === "loose" || scale.get() > 1.001) {
          beginPan(point);
        } else if (
          callbacksRef.current.onSwipeDismiss &&
          pointerType !== "mouse" &&
          deltaY > Math.abs(deltaX)
        ) {
          beginPan(point);
          mode = "dismiss";
        } else if (
          callbacksRef.current.horizontalSwipe &&
          Math.abs(deltaX) > Math.abs(deltaY)
        ) {
          beginPan(point);
          mode = "swipe";
        } else {
          mode = "ignore";
        }
        return;
      }

      if (mode === "pan" || mode === "dismiss" || mode === "swipe") {
        const now = performance.now();
        samples.push({ ...point, time: now });
        samples = samples.filter((sample) => now - sample.time < 100);
        if (mode === "swipe") {
          callbacksRef.current.horizontalSwipe?.onMove(point.x - start.x);
          return;
        }
        const nextX = origin.x + point.x - start.x;
        const nextY = origin.y + point.y - start.y;
        if (mode === "dismiss") {
          const progress = clamp(nextY / DISMISS_RANGE, 0, 1);
          x.set(nextX);
          y.set(nextY < 0 ? rubberBand(nextY, 0, surface.clientHeight) : nextY);
          scale.set(1 - progress * 0.2);
          dismissProgress.set(progress);
          return;
        }
        const limits = getLimits(origin.scale);
        x.set(rubberBand(nextX, limits.x, surface.clientWidth));
        y.set(rubberBand(nextY, limits.y, surface.clientHeight));
        return;
      }

      if (mode === "pinch" && pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        const nextScale = rubberBandScale(
          (origin.scale * distance) / pinchDistance,
          minScale,
          maxScale,
        );
        const ratio = nextScale / origin.scale;
        const limits = getLimits(nextScale);
        // 双指中点既是缩放基准，也带动平移
        x.set(
          rubberBand(
            middle.x - (start.x - origin.x) * ratio,
            limits.x,
            surface.clientWidth,
          ),
        );
        y.set(
          rubberBand(
            middle.y - (start.y - origin.y) * ratio,
            limits.y,
            surface.clientHeight,
          ),
        );
        scale.set(nextScale);
      }
    };

    /** 回到允许的倍数与边界内 */
    const settleIntoBounds = () => {
      const current = readTransform();
      const nextScale = clamp(current.scale, minScale, maxScale);
      const ratio = nextScale / current.scale;
      const limits = getLimits(nextScale);
      const next = {
        x: clamp(current.x * ratio, -limits.x, limits.x),
        y: clamp(current.y * ratio, -limits.y, limits.y),
        scale: nextScale,
      };
      if (
        next.x === current.x &&
        next.y === current.y &&
        next.scale === current.scale &&
        dismissProgress.get() === 0
      ) {
        return;
      }
      void settle(next, SETTLE_TRANSITION);
    };

    const getVelocity = (): Point => {
      const now = performance.now();
      const recent = samples.filter((sample) => now - sample.time < 100);
      const first = recent[0];
      const last = recent[recent.length - 1];
      if (!first || !last || last.time - first.time < 8) return { x: 0, y: 0 };
      const seconds = (last.time - first.time) / 1000;
      return {
        x: (last.x - first.x) / seconds,
        y: (last.y - first.y) / seconds,
      };
    };

    /** 松手后带着速度滑行，碰到边界回弹 */
    const glide = (velocity: Point) => {
      const current = readTransform();
      const limits = getLimits(current.scale);
      const animations = (["x", "y"] as const).map((axis) => {
        const value = axis === "x" ? x : y;
        const limit = limits[axis];
        const speed = velocity[axis];
        const from = current[axis];
        if (Math.abs(from) > limit || Math.abs(speed) < 40) {
          return animate(value, clamp(from, -limit, limit), SETTLE_TRANSITION);
        }
        // 终点与当前值相同时 Motion 会直接跳过动画，所以给出预估的落点
        return animate(value, from + speed * 0.2, {
          type: "inertia",
          velocity: speed,
          power: 0.2,
          timeConstant: 180,
          min: -limit,
          max: limit,
          bounceStiffness: 320,
          bounceDamping: 40,
        });
      });
      animationsRef.current = animations;
    };

    const handlePointerEnd = (event: PointerEvent) => {
      if (!pointers.delete(event.pointerId)) return;
      const cancelled = event.type === "pointercancel";
      if (cancelled) moved = true;

      if (pointers.size === 1) {
        // 双指抬起一指后，剩下的手指继续平移，避免画面跳动
        const [rest] = pointers.values();
        beginPan(rest);
        return;
      }

      const endedMode = mode;
      mode = "idle";
      setDragging(false);

      if (endedMode === "swipe") {
        endSwipe(cancelled);
        return;
      }

      if (endedMode === "dismiss") {
        const velocity = getVelocity();
        if (
          !cancelled &&
          (y.get() > DISMISS_DISTANCE || velocity.y > DISMISS_VELOCITY) &&
          velocity.y > -100
        ) {
          callbacksRef.current.onSwipeDismiss?.();
          return;
        }
        settleIntoBounds();
        return;
      }

      const current = scale.get();
      const outOfRange =
        current < minScale - 0.001 || current > maxScale + 0.001;
      if (
        endedMode === "pan" &&
        !cancelled &&
        !outOfRange &&
        !reduceMotion
      ) {
        glide(getVelocity());
      } else {
        settleIntoBounds();
      }
    };

    // 点按放在 click 中处理：若在 pointerup 时就关闭界面，随后的 click 会落到背后的元素上
    const handleClick = (event: MouseEvent) => {
      if (isInteractiveTarget(event.target)) return;
      if (moved) {
        moved = false;
        return;
      }
      const { onTap: tap } = callbacksRef.current;
      const onContent = pressedOnContent;
      const canDoubleTap =
        doubleTapScale !== undefined && (pointerType !== "mouse" || !tap);
      if (!canDoubleTap || (tap && !onContent)) {
        tap?.({ onContent });
        return;
      }

      const point = toLocal(event.clientX, event.clientY);
      const now = performance.now();
      window.clearTimeout(tapTimer);
      if (
        lastTap &&
        now - lastTap.time < DOUBLE_TAP_INTERVAL &&
        Math.hypot(point.x - lastTap.x, point.y - lastTap.y) <
          DOUBLE_TAP_DISTANCE
      ) {
        lastTap = null;
        if (scale.get() > 1.01) reset();
        else zoomAt(point, () => doubleTapScale, SETTLE_TRANSITION);
        return;
      }
      lastTap = { ...point, time: now };
      if (tap) {
        tapTimer = window.setTimeout(
          () => tap({ onContent }),
          DOUBLE_TAP_INTERVAL,
        );
      }
    };

    // React 的 onWheel 是 passive 监听，无法阻止页面滚动与浏览器缩放
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (pointers.size > 0) return;
      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 40
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? MAX_WHEEL_DELTA
            : 1;
      const maxDelta = event.ctrlKey ? MAX_PINCH_WHEEL_DELTA : MAX_WHEEL_DELTA;
      const delta = clamp(event.deltaY * unit, -maxDelta, maxDelta);
      if (delta === 0) return;
      const isStep = !event.ctrlKey && Math.abs(delta) >= WHEEL_STEP_DELTA;
      const sensitivity = event.ctrlKey
        ? PINCH_WHEEL_SENSITIVITY
        : WHEEL_SENSITIVITY;
      zoomAt(
        toLocal(event.clientX, event.clientY),
        (current) => current * Math.exp(-delta * sensitivity),
        isStep ? WHEEL_TRANSITION : null,
      );
    };

    // Safari 的触控板捏合只派发私有的 gesture 事件；触屏上也会派发，但已由指针事件处理
    const handleGestureStart = (event: Event) => {
      event.preventDefault();
      gestureScale = 1;
    };
    const handleGestureChange = (event: Event) => {
      event.preventDefault();
      const gesture = event as Event & {
        scale?: number;
        clientX?: number;
        clientY?: number;
      };
      if (pointers.size > 0 || !gesture.scale) return;
      const ratio = gesture.scale / gestureScale;
      gestureScale = gesture.scale;
      zoomAt(
        toLocal(gesture.clientX ?? 0, gesture.clientY ?? 0),
        (current) => current * ratio,
        null,
      );
    };
    const preventDefault = (event: Event) => event.preventDefault();
    const handleDragStart = (event: DragEvent) => {
      // 放大后拖动用于平移，不触发浏览器的图片拖拽
      if (scale.get() > 1.001) event.preventDefault();
    };
    const handleResize = () => {
      if (pointers.size === 0) settleIntoBounds();
    };

    const passive = { passive: false } as const;
    surface.addEventListener("pointerdown", handlePointerDown);
    surface.addEventListener("pointermove", handlePointerMove);
    surface.addEventListener("pointerup", handlePointerEnd);
    surface.addEventListener("pointercancel", handlePointerEnd);
    surface.addEventListener("click", handleClick);
    surface.addEventListener("dragstart", handleDragStart);
    surface.addEventListener("wheel", handleWheel, passive);
    surface.addEventListener("touchmove", preventDefault, passive);
    surface.addEventListener("gesturestart", handleGestureStart, passive);
    surface.addEventListener("gesturechange", handleGestureChange, passive);
    surface.addEventListener("gestureend", preventDefault, passive);
    window.addEventListener("resize", handleResize);

    return () => {
      window.clearTimeout(tapTimer);
      setDragging(false);
      if (mode === "swipe") endSwipe(true);
      surface.removeEventListener("pointerdown", handlePointerDown);
      surface.removeEventListener("pointermove", handlePointerMove);
      surface.removeEventListener("pointerup", handlePointerEnd);
      surface.removeEventListener("pointercancel", handlePointerEnd);
      surface.removeEventListener("click", handleClick);
      surface.removeEventListener("dragstart", handleDragStart);
      surface.removeEventListener("wheel", handleWheel);
      surface.removeEventListener("touchmove", preventDefault);
      surface.removeEventListener("gesturestart", handleGestureStart);
      surface.removeEventListener("gesturechange", handleGestureChange);
      surface.removeEventListener("gestureend", preventDefault);
      window.removeEventListener("resize", handleResize);
    };
  }, [
    boundary,
    contentRef,
    dismissProgress,
    doubleTapScale,
    enabled,
    getLimits,
    maxScale,
    minScale,
    reduceMotion,
    reset,
    scale,
    settle,
    stop,
    surfaceRef,
    x,
    y,
    zoomAt,
  ]);

  return useMemo(
    () => ({
      x,
      y,
      scale,
      dismissProgress,
      zoomBy,
      reset,
      animateTo: settle,
      handleKey,
    }),
    [dismissProgress, handleKey, reset, scale, settle, x, y, zoomBy],
  );
}
