"use client";

import React, {
  createContext,
  useCallback,
  useContext,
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
  MotionConfig,
  animate,
  motion,
  useMotionValue,
  useMotionValueEvent,
  usePresence,
  useReducedMotion,
  useTransform,
  type MotionValue,
} from "motion/react";
import {
  ChevronLeft,
  ChevronRight,
  ImageIcon,
  LoaderCircle,
  X,
} from "lucide-react";
import { Dialog } from "radix-ui";
import { cn } from "@/lib/utils";
import { SmoothCorners } from "@/components/qiuye-ui/smooth-corners";
import { usePreventScroll } from "@/hooks/use-prevent-scroll";
import { useHoverSupport } from "@/hooks/use-hover-support";
import {
  useZoomPan,
  type HorizontalSwipeHandlers,
  type ZoomPanControls,
  type ZoomPanTransform,
} from "@/hooks/use-zoom-pan";

const roundedClasses = {
  none: "rounded-none",
  sm: "rounded-sm",
  md: "rounded-md",
  lg: "rounded-lg",
  xl: "rounded-xl",
  "2xl": "rounded-2xl",
  "3xl": "rounded-3xl",
  full: "rounded-full",
} as const;

type RoundedSize = keyof typeof roundedClasses;

const smoothCornerRadii: Record<RoundedSize, number> = {
  none: 0,
  sm: 2,
  md: 6,
  lg: 10,
  xl: 14,
  "2xl": 16,
  "3xl": 24,
  full: 9999,
};

interface ImageDimensions {
  src: string;
  width: number;
  height: number;
}

interface ImageSize {
  width: number;
  height: number;
}

type BaseImageProps = Omit<
  React.ComponentPropsWithoutRef<"img">,
  | "src"
  | "width"
  | "height"
  | "onDrag"
  | "onDragStart"
  | "onDragEnd"
  | "onAnimationStart"
  | "onAnimationEnd"
  | "onAnimationIteration"
  | "onAnimationStartCapture"
  | "onAnimationEndCapture"
  | "onAnimationIterationCapture"
>;

/** ImageViewer 组件的属性 */
interface ImageViewerProps extends BaseImageProps {
  /**
   * 图片源地址，支持 URL 字符串或 Blob 对象
   * - 传入 `string` 时作为 `<img>` 的 `src`
   * - 传入 `Blob` 时自动通过 `URL.createObjectURL` 创建临时 URL
   * - 未提供或为空字符串时显示占位符
   */
  src?: string | Blob;
  /**
   * 灯箱中使用的高清图地址。打开灯箱后才开始加载，加载完成前先显示 `src`；
   * 传入后灯箱图片会放大到占满可用空间，不受 `src` 自身尺寸限制
   */
  lightboxSrc?: string;
  /**
   * 图片宽高比（如 `16 / 9` 或 `"16 / 9"`），用于在加载完成前预留空间，避免页面跳动。
   * 不会裁切图片；已传入 `width` 与 `height` 时可省略
   */
  aspectRatio?: number | string;
  /** 图片宽度，作为 `<img>` 的 `width` 属性；与 `height` 一起传入时用于预留空间 */
  width?: number | string;
  /** 图片高度，作为 `<img>` 的 `height` 属性；与 `width` 一起传入时用于预留空间 */
  height?: number | string;
  /**
   * 缩略图的圆角大小
   * @default "lg"
   */
  rounded?: RoundedSize;
  /**
   * 灯箱（Lightbox）中图片的圆角大小，未设置时继承 `rounded` 的值
   */
  lightboxRounded?: RoundedSize;
  /**
   * 是否启用 Figma/iOS 风格平滑圆角。
   * 启用后会根据 `rounded` 和 `lightboxRounded` 对缩略图、骨架屏和灯箱图片做渐进增强。
   * `rounded="none"` 与 `rounded="full"` 会保留原始几何语义，不应用平滑圆角。
   * @default false
   */
  smoothCorners?: boolean;
  /**
   * 平滑圆角强度，范围 0..1。仅在 `smoothCorners` 为 true 时生效
   * @default 0.7
   */
  smoothCornerSmoothing?: number;
  /**
   * 缩略图外层容器的自定义 className
   */
  wrapperClassName?: string;
  /**
   * 灯箱中图片的自定义 className
   */
  lightboxClassName?: string;
  /**
   * 灯箱遮罩层的自定义 className
   */
  overlayClassName?: string;
  /**
   * 灯箱遮罩层是否启用背景模糊效果
   * @default false
   */
  overlayBlur?: boolean;
  /**
   * 灯箱图片距离视口边缘的最小内边距（像素），最小值为 16
   * @default 32
   */
  lightboxPadding?: number;
  /**
   * 是否启用灯箱预览功能，点击缩略图后展开全屏查看
   * @default true
   */
  enableLightbox?: boolean;
  /**
   * 灯箱是否打开（受控）。图片加载完成后才会真正展开。
   * 位于 `ImageViewerGroup` 中时不生效，请改用组的 `index`
   */
  open?: boolean;
  /**
   * 灯箱打开或关闭时的回调。
   * 位于 `ImageViewerGroup` 中时，在灯箱切换到这张图或离开这张图时触发
   */
  onOpenChange?: (open: boolean) => void;
  /**
   * 非灯箱模式下图片的最大高度
   * - 传入 `number` 时单位为 px
   * - 传入 `string` 时作为 CSS 值（如 `"50vh"`）
   */
  maxHeight?: number | string;
  /**
   * 非灯箱模式下图片的最大宽度
   * - 传入 `number` 时单位为 px
   * - 传入 `string` 时作为 CSS 值（如 `"300px"`）
   */
  maxWidth?: number | string;
  /**
   * 缩略图鼠标悬浮时的缩放倍数（例如 `1.05` 表示放大 5%），不设置则无悬浮效果
   */
  hoverScale?: number;
  /**
   * 悬浮动画的弹性系数（0–1），仅在设置 `hoverScale` 时生效
   * @default 0.25
   */
  hoverBounce?: number;
  /**
   * 悬浮动画的时长（秒），仅在设置 `hoverScale` 时生效
   * @default 0.65
   */
  hoverDuration?: number;
  /**
   * 是否允许用户选中/复制/拖拽图片
   *
   * 设为 `false` 时会禁用浏览器原生选中，防止长按等交互触发意外效果
   * @default false
   */
  selectable?: boolean;
  /**
   * 界面文案（用于国际化），未传入的字段使用 `DEFAULT_IMAGE_VIEWER_LABELS`
   */
  labels?: Partial<ImageViewerLabels>;
}

/** ImageViewer 的界面文案 */
export interface ImageViewerLabels {
  /** 未提供图片地址时的占位文案，参数为图片的 `alt` */
  emptySource: (alt: string | undefined) => string;
  /** 图片加载失败时的提示 */
  loadError: string;
  /** 灯箱对话框的无障碍标签，参数为图片的 `alt` */
  lightbox: (alt: string | undefined) => string;
  /** 缩略图按钮的无障碍标签，参数为图片的 `alt` */
  open: (alt: string | undefined) => string;
  /** 灯箱关闭按钮 */
  close: string;
  /** 多图切换：上一张按钮 */
  previous: string;
  /** 多图切换：下一张按钮 */
  next: string;
  /** 多图切换：切换后由读屏软件朗读的位置，`current` 从 1 开始 */
  position: (current: number, total: number) => string;
}

/** ImageViewer 默认界面文案 */
export const DEFAULT_IMAGE_VIEWER_LABELS: ImageViewerLabels = {
  emptySource: (alt) => (alt ? `图片占位: ${alt}` : "图片链接为空"),
  loadError: "图片加载失败",
  lightbox: (alt) => (alt ? `查看图片：${alt}` : "查看图片"),
  open: (alt) => (alt ? `查看大图：${alt}` : "查看大图"),
  close: "关闭",
  previous: "上一张",
  next: "下一张",
  position: (current, total) => `第 ${current} 张，共 ${total} 张`,
};

const DEFAULT_PADDING = 32;
const MAX_LIGHTBOX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2.5;
/** 下滑关闭过程中，遮罩最多变淡的比例 */
const DISMISS_OVERLAY_FADE = 0.7;
const MORPH_TRANSITION: {
  duration: number;
  ease: [number, number, number, number];
} = { duration: 0.45, ease: [0.4, 0, 0.1, 1] };
const FADE_DURATION = 0.2;
const IDENTITY: ZoomPanTransform = { x: 0, y: 0, scale: 1 };

/** 多图切换时相邻两张图所在画面的间隔（px） */
const SLIDE_GAP = 24;
const SLIDE_DURATION = 0.45;
/** 滑动超过画面宽度的该比例，或松手速度（px/s）达到阈值时切换 */
const SWIPE_DISTANCE_RATIO = 0.3;
const SWIPE_VELOCITY = 350;
/** 触控板横向滑动：累计位移（px）达到后切换一次 */
const WHEEL_SWIPE_DISTANCE = 50;
/** 停顿超过该时长（ms）后，一定是新的一次滑动 */
const WHEEL_SWIPE_IDLE = 160;
/** 用最近一段时间（ms）的位移估算速度，抹平事件合并造成的逐个抖动 */
const WHEEL_SPEED_WINDOW = 80;
/** 速度降到峰值的该比例以下，视为进入松手后的惯性 */
const WHEEL_DECAY_RATIO = 0.6;
/** 惯性中速度从最低点回升到该倍数加余量（px/ms）以上，视为新的一次滑动 */
const WHEEL_REGAIN_RATIO = 1.6;
const WHEEL_REGAIN_SLOP = 0.25;
/** 小于该位移（px）的反向或纵向滚动视为抖动 */
const WHEEL_JITTER = 4;

const formatSize = (value: number | string | undefined): string | undefined => {
  if (value === undefined) return undefined;
  return typeof value === "number" ? `${value}px` : value;
};

const canUseSmoothCorners = (rounded: RoundedSize) =>
  rounded !== "none" && rounded !== "full";

const getLightboxImageSize = (
  dimensions: ImageDimensions,
  padding: number,
  allowUpscale: boolean
): ImageSize => {
  const maxWidth = Math.max(
    1,
    document.documentElement.clientWidth - padding * 2
  );
  const maxHeight = Math.max(1, window.innerHeight - padding * 2);
  const fitScale = Math.min(
    maxWidth / dimensions.width,
    maxHeight / dimensions.height
  );
  const scale = allowUpscale ? fitScale : Math.min(1, fitScale);

  return {
    width: Math.round(dimensions.width * scale),
    height: Math.round(dimensions.height * scale),
  };
};

/** 灯箱图片与缩略图重合时的状态 */
interface ThumbnailMorph {
  transform: ZoomPanTransform;
  /** 缩略图被 object-cover 裁掉的部分，单位是灯箱图片自身的像素 */
  insetX: number;
  insetY: number;
  /** 缩略图圆角换算到灯箱图片上的大小 */
  radius: number;
}

const readRadius = (element: Element) =>
  parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0;

/** 计算灯箱图片移动到缩略图位置所需的变换；缩略图不可见时返回 null */
const measureThumbnailMorph = (
  thumbnail: HTMLElement | null,
  size: ImageSize
): ThumbnailMorph | null => {
  const rect = thumbnail?.getBoundingClientRect();
  if (!thumbnail || !rect || rect.width < 1 || rect.height < 1) return null;
  const scale = Math.max(rect.width / size.width, rect.height / size.height);
  // 灯箱铺满的是扣除滚动条后的宽度，innerWidth 包含滚动条，会差半个滚动条
  const viewportWidth = document.documentElement.clientWidth;
  return {
    transform: {
      x: rect.left + rect.width / 2 - viewportWidth / 2,
      y: rect.top + rect.height / 2 - window.innerHeight / 2,
      scale,
    },
    insetX: Math.max(0, (size.width - rect.width / scale) / 2),
    insetY: Math.max(0, (size.height - rect.height / scale) / 2),
    radius: readRadius(thumbnail) / scale,
  };
};

/** 切换后关闭时，缩略图可能在屏幕外，或在横向滚动的容器中被裁掉 */
const revealInViewport = (thumbnail: HTMLElement | null) => {
  const rect = thumbnail?.getBoundingClientRect();
  if (!thumbnail || !rect) return;
  const isOffscreen = rect.bottom <= 0 || rect.top >= window.innerHeight;
  thumbnail.scrollIntoView({
    // 居中可以避开吸顶导航；已经可见时尽量不滚动页面
    block: isOffscreen ? "center" : "nearest",
    inline: "nearest",
    behavior: "instant",
  });
};

/**
 * 从 wheel 事件中识别触控板的一次次横向滑动，每次滑动只返回一次方向，其余返回 0。
 *
 * 松手后系统还会发出约一秒的惯性事件，浏览器不提供手势阶段，不能靠停顿区分前后两次滑动：
 * 连续滑动时事件从不中断。惯性的速度只会下降，因此以速度回升或反向作为新滑动的开始。
 */
const createWheelSwipeDetector = () => {
  let samples: Array<{ delta: number; time: number }> = [];
  let lastTime = -Infinity;
  let direction = 0;
  let distance = 0;
  let handled = false;
  let peak = 0;
  /** 进入惯性后的最低速度，尚未进入惯性时为 null */
  let valley: number | null = null;

  return (delta: number, time: number): 1 | -1 | 0 => {
    const sign = Math.sign(delta);
    const isReversed = sign !== direction && Math.abs(delta) >= WHEEL_JITTER;
    if (time - lastTime > WHEEL_SWIPE_IDLE || isReversed) {
      samples = [];
      direction = sign;
      distance = 0;
      handled = false;
    }
    lastTime = time;
    samples = samples.filter(
      (sample) => time - sample.time < WHEEL_SPEED_WINDOW
    );
    samples.push({ delta, time });
    const speed =
      Math.abs(samples.reduce((total, sample) => total + sample.delta, 0)) /
      WHEEL_SPEED_WINDOW;

    if (handled) {
      if (valley === null) {
        // 切换时手指可能仍在加速，先等速度明显回落
        peak = Math.max(peak, speed);
        if (speed < peak * WHEEL_DECAY_RATIO) valley = speed;
        return 0;
      }
      valley = Math.min(valley, speed);
      if (speed < valley * WHEEL_REGAIN_RATIO + WHEEL_REGAIN_SLOP) return 0;
      distance = 0;
      handled = false;
    }

    distance += delta;
    if (Math.abs(distance) < WHEEL_SWIPE_DISTANCE) return 0;
    handled = true;
    peak = speed;
    valley = null;
    return distance > 0 ? 1 : -1;
  };
};

/** 空格键需要留给灯箱内的按钮，不能被滚动拦截吞掉 */
const ignoreButtonTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement && target.closest("button") !== null;

type ReserveVars = React.CSSProperties &
  Partial<Record<"--image-viewer-width" | "--image-viewer-ratio", string>>;

/**
 * 加载完成前的占位尺寸。通过类名而不是行内样式给出，
 * 这样用户在 `className` 中写的宽高会经由 tailwind-merge 覆盖占位尺寸
 */
const getReservedSize = (
  aspectRatio: number | string | undefined,
  width: number | string | undefined,
  height: number | string | undefined
): { className: string; style: ReserveVars } => {
  const pixelWidth = Number(width);
  const pixelHeight = Number(height);
  const ratio =
    aspectRatio ??
    (pixelWidth > 0 && pixelHeight > 0
      ? `${pixelWidth} / ${pixelHeight}`
      : undefined);
  return {
    className: cn(
      "w-[var(--image-viewer-width)]",
      ratio === undefined
        ? "aspect-video max-h-80"
        : "aspect-[var(--image-viewer-ratio)]"
    ),
    style: {
      "--image-viewer-width":
        pixelWidth > 0 ? `${pixelWidth}px` : String(width ?? "100%"),
      ...(ratio !== undefined && { "--image-viewer-ratio": String(ratio) }),
    },
  };
};

/** 灯箱中一张图片所需的全部信息，由各个 ImageViewer 提供 */
interface LightboxItem {
  id: string;
  /** 始终存在的外层元素，用于按页面顺序排列组内图片 */
  anchorRef: React.RefObject<HTMLElement | null>;
  thumbnailRef: React.RefObject<HTMLImageElement | null>;
  src: string | undefined;
  highResSrc: string | undefined;
  alt: string | undefined;
  title: string | undefined;
  /** 图片尚未加载完成时为 null */
  dimensions: ImageDimensions | null;
  failed: boolean;
  padding: number;
  rounded: RoundedSize;
  smoothCorners: boolean;
  smoothCornerSmoothing: number;
  imageClassName: string | undefined;
  overlayClassName: string | undefined;
  overlayBlur: boolean;
  selectable: boolean;
}

const getItemSize = (item: LightboxItem): ImageSize | null =>
  item.dimensions
    ? getLightboxImageSize(
        item.dimensions,
        item.padding,
        Boolean(item.highResSrc)
      )
    : null;

type SlideControls = Pick<ZoomPanControls, "scale" | "handleKey">;

interface LightboxSlideProps {
  item: LightboxItem;
  /** 是否为当前图片，只有当前图片响应手势 */
  active: boolean;
  isPresent: boolean;
  /** 挂载时从缩略图位置展开，仅用于打开灯箱时的那一张 */
  morphIn: boolean;
  /** 灯箱已经展开，图片可以显示阴影 */
  isExpanded: boolean;
  /** 关闭时先把缩略图滚动到可视区域。切换后的缩略图可能在屏幕之外 */
  revealThumbnail: boolean;
  reduceMotion: boolean;
  labels: ImageViewerLabels;
  surfaceRef: React.RefObject<HTMLDivElement | null>;
  /** 当前图片的缩放状态与键盘处理，供灯箱统一分发按键 */
  controlsRef: React.RefObject<SlideControls | null>;
  horizontalSwipe: HorizontalSwipeHandlers | undefined;
  onClose: () => void;
  onExited: () => void;
  onZoomedChange: (zoomed: boolean) => void;
  onDismissProgress: (progress: number) => void;
}

/** 灯箱中的一张图片。缩放与位移状态各自独立，切走后回到原始大小 */
function LightboxSlide({
  item,
  active,
  isPresent,
  morphIn,
  isExpanded,
  revealThumbnail,
  reduceMotion,
  labels,
  surfaceRef,
  controlsRef,
  horizontalSwipe,
  onClose,
  onExited,
  onZoomedChange,
  onDismissProgress,
}: LightboxSlideProps) {
  const { highResSrc, src, thumbnailRef, selectable } = item;
  const imageRef = useRef<HTMLImageElement | null>(null);
  const [highResReady, setHighResReady] = useState(false);
  const [size, setSize] = useState(() => getItemSize(item));
  const hasImage = size !== null && !item.failed;
  // 入场从缩略图所在位置开始；减弱动态效果或缩略图不可见时改为淡入
  const [initialMorph] = useState(() =>
    morphIn && size && !reduceMotion
      ? measureThumbnailMorph(thumbnailRef.current, size)
      : null
  );
  const morphRef = useRef<ThumbnailMorph | null>(initialMorph);
  // 1 表示与缩略图重合，0 表示灯箱中的正常状态
  const morphProgress = useMotionValue(initialMorph ? 1 : 0);
  const opacity = useMotionValue(initialMorph || (!active && hasImage) ? 1 : 0);
  const baseRadiusRef = useRef(0);

  const { x, y, scale, dismissProgress, animateTo, handleKey } = useZoomPan({
    surfaceRef,
    contentRef: imageRef,
    enabled: active && isPresent,
    initialTransform: initialMorph?.transform,
    maxScale: hasImage ? MAX_LIGHTBOX_SCALE : 1,
    doubleTapScale: DOUBLE_TAP_SCALE,
    onTap: onClose,
    onSwipeDismiss: onClose,
    horizontalSwipe,
  });

  useLayoutEffect(() => {
    if (active) controlsRef.current = { scale, handleKey };
  }, [active, controlsRef, handleKey, scale]);

  // 裁切与圆角随进度在缩略图和灯箱之间过渡，直接写样式以免逐帧渲染
  const applyMorph = useCallback((progress: number) => {
    const image = imageRef.current;
    const morph = morphRef.current;
    if (!image || !morph) return;
    if (progress <= 0) {
      image.style.removeProperty("border-radius");
      image.style.removeProperty("clip-path");
      return;
    }
    const base = baseRadiusRef.current;
    const radius = base + (morph.radius - base) * progress;
    image.style.borderRadius = `${radius}px`;
    if (morph.insetX > 0.5 || morph.insetY > 0.5) {
      image.style.clipPath = `inset(${morph.insetY * progress}px ${morph.insetX * progress}px round ${radius}px)`;
    }
  }, []);

  useLayoutEffect(() => {
    if (!hasImage) return;
    if (imageRef.current) baseRadiusRef.current = readRadius(imageRef.current);
    applyMorph(morphProgress.get());
  }, [applyMorph, hasImage, morphProgress]);

  useMotionValueEvent(morphProgress, "change", applyMorph);

  // 退场途中父组件重新渲染会产生新的回调，用 ref 读取以免动画重新开始
  const latestRef = useRef({ size, onExited });
  useEffect(() => {
    latestRef.current = { size, onExited };
  });

  // 打开后（包括退场途中被重新打开）与切走后，都回到居中的原始大小
  useEffect(() => {
    if (!isPresent) return;
    void animateTo(IDENTITY, MORPH_TRANSITION);
    const morphing = animate(morphProgress, 0, MORPH_TRANSITION);
    return () => morphing.stop();
  }, [active, animateTo, isPresent, morphProgress]);

  useEffect(() => {
    if (!isPresent || !hasImage) return;
    const fading = animate(opacity, 1, { duration: FADE_DURATION });
    return () => fading.stop();
  }, [hasImage, isPresent, opacity]);

  // 退场从当前的缩放、位移直接回到缩略图，可以随时被重新打开打断
  useEffect(() => {
    if (isPresent || !active) return;
    const thumbnail = thumbnailRef.current;
    if (revealThumbnail) revealInViewport(thumbnail);
    const currentSize = latestRef.current.size;
    const morph =
      reduceMotion || !currentSize
        ? null
        : measureThumbnailMorph(thumbnail, currentSize);
    let cancelled = false;
    const finish = () => {
      if (!cancelled) latestRef.current.onExited();
    };
    // 没有可以返回的位置时原地淡出
    if (!morph) {
      const fading = animate(opacity, 0, { duration: FADE_DURATION });
      void fading.then(finish);
      return () => {
        cancelled = true;
        fading.stop();
      };
    }
    morphRef.current = morph;
    opacity.set(1);
    const morphing = animate(morphProgress, 1, MORPH_TRANSITION);
    void animateTo(morph.transform, MORPH_TRANSITION).then(finish);
    return () => {
      cancelled = true;
      morphing.stop();
    };
  }, [
    active,
    animateTo,
    isPresent,
    morphProgress,
    opacity,
    reduceMotion,
    revealThumbnail,
    thumbnailRef,
  ]);

  useEffect(() => {
    const updateSize = () => setSize(getItemSize(item));
    updateSize();
    window.addEventListener("resize", updateSize);
    return () => window.removeEventListener("resize", updateSize);
  }, [item]);

  // 高清图先在后台解码，完成后再替换，避免替换瞬间出现空白
  useEffect(() => {
    if (!highResSrc) return;
    let cancelled = false;
    const image = new Image();
    image.src = highResSrc;
    image
      .decode()
      .then(() => {
        if (!cancelled) setHighResReady(true);
      })
      .catch(() => {
        // 高清图加载失败时继续显示原图
      });
    return () => {
      cancelled = true;
      setHighResReady(false);
    };
  }, [highResSrc]);

  useMotionValueEvent(scale, "change", (latest) => {
    if (active) onZoomedChange(latest > 1.001);
  });
  useMotionValueEvent(dismissProgress, "change", (latest) => {
    if (active) onDismissProgress(latest);
  });

  if (!hasImage) {
    return (
      <motion.div
        className="flex flex-col items-center gap-3 px-8 text-center text-sm text-white/80"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: FADE_DURATION }}
      >
        {item.failed ? (
          <>
            <ImageIcon aria-hidden className="size-12 text-white/50" />
            {labels.loadError}
          </>
        ) : (
          <LoaderCircle
            aria-hidden
            className="size-8 animate-spin motion-reduce:animate-none"
          />
        )}
      </motion.div>
    );
  }

  return (
    <motion.div style={{ x, y, scale, opacity }}>
      <SmoothCorners
        asChild
        radius={smoothCornerRadii[item.rounded]}
        smoothing={item.smoothCornerSmoothing}
        disabled={!item.smoothCorners || !canUseSmoothCorners(item.rounded)}
      >
        <img
          ref={imageRef}
          src={highResSrc && highResReady ? highResSrc : src}
          alt={item.alt || ""}
          title={item.title}
          width={size.width}
          height={size.height}
          draggable={selectable}
          className={cn(
            "block max-w-none object-contain shadow-2xl",
            !selectable && "select-none",
            roundedClasses[item.rounded],
            item.imageClassName
          )}
          style={{
            // 与缩略图重合时不带阴影，避免首尾出现跳变
            boxShadow: isPresent && isExpanded ? undefined : "none",
            transition: "box-shadow 0.3s ease-out",
            ...(!selectable && { WebkitTouchCallout: "none" }),
          }}
          loading="eager"
        />
      </SmoothCorners>
    </motion.div>
  );
}

interface LightboxNavigation {
  id: string;
  /** 当前图片在轨道上的位置，向后切换加 1。循环时会超出图片数量 */
  position: number;
  /** 切换动画途中仍可能露出的图片，动画结束后清空 */
  trail: Array<{ position: number; id: string }>;
}

interface ImageLightboxProps {
  items: LightboxItem[];
  currentId: string;
  loop: boolean;
  labels: ImageViewerLabels;
  onCurrentChange: ((id: string) => void) | undefined;
  onClose: () => void;
}

const lightboxButtonClassName =
  "pointer-events-auto absolute flex size-10 cursor-pointer items-center justify-center rounded-full bg-black/45 text-white/90 outline-none transition-[background-color,color,opacity] hover:bg-black/65 hover:text-white focus-visible:ring-2 focus-visible:ring-white/80 aria-disabled:cursor-default aria-disabled:opacity-35 aria-disabled:hover:bg-black/45";

/** 灯箱内容。每次打开都重新挂载，切换、缩放与位移状态随之归零 */
function ImageLightbox({
  items,
  currentId,
  loop,
  labels,
  onCurrentChange,
  onClose,
}: ImageLightboxProps) {
  const [isPresent, safeToRemove] = usePresence();
  const reduceMotion = useReducedMotion() ?? false;
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<SlideControls | null>(null);
  const overlayOpacity = useMotionValue(0);
  const [isZoomed, setIsZoomed] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [entryId] = useState(currentId);

  const [navigation, setNavigation] = useState<LightboxNavigation>(() => ({
    id: currentId,
    position: 0,
    trail: [],
  }));
  const { position } = navigation;
  const currentIndex = Math.max(
    0,
    items.findIndex((item) => item.id === navigation.id)
  );
  const currentItem = items[currentIndex];
  const hasMultiple = items.length > 1;

  const getItemAt = (offset: number): LightboxItem | undefined => {
    if (offset === 0) return currentItem;
    if (!hasMultiple) return undefined;
    const index = currentIndex + offset;
    return items[
      loop ? ((index % items.length) + items.length) % items.length : index
    ];
  };

  // 轨道位置以“张”为单位，换算成百分比位移后不受窗口尺寸变化影响
  const track: MotionValue<number> = useMotionValue(0);
  const trackX = useTransform(
    track,
    (value) => `calc(${value * -100}% - ${value * SLIDE_GAP}px)`
  );
  const trackAnimationRef = useRef<{ stop: () => void } | null>(null);
  const directionRef = useRef(0);
  const releaseVelocityRef = useRef(0);

  const settleTrack = useCallback(
    (target: number, velocity = 0) => {
      trackAnimationRef.current?.stop();
      const clearTrail = () =>
        setNavigation((previous) =>
          previous.trail.length > 0 ? { ...previous, trail: [] } : previous
        );
      if (reduceMotion || track.get() === target) {
        track.set(target);
        clearTrail();
        return;
      }
      trackAnimationRef.current = animate(track, target, {
        type: "spring",
        bounce: 0,
        duration: SLIDE_DURATION,
        velocity: Math.min(6, Math.max(-6, velocity)),
        onComplete: clearTrail,
      });
    },
    [reduceMotion, track]
  );
  useEffect(() => () => trackAnimationRef.current?.stop(), []);

  // 当前图片由外部决定（按钮、手势或受控的 index），这里换算成轨道上的前后关系
  const resolveDirection = () => {
    const hinted = directionRef.current;
    directionRef.current = 0;
    if (hinted !== 0 && getItemAt(hinted)?.id === currentId) return hinted;
    return items.findIndex((item) => item.id === currentId) < currentIndex
      ? -1
      : 1;
  };
  const resolveDirectionRef = useRef(resolveDirection);
  useLayoutEffect(() => {
    resolveDirectionRef.current = resolveDirection;
  });
  const navigationId = navigation.id;
  useLayoutEffect(() => {
    if (currentId === navigationId) return;
    const direction = resolveDirectionRef.current();
    setIsZoomed(false);
    setNavigation((previous) => ({
      id: currentId,
      position: previous.position + direction,
      trail: [
        ...previous.trail,
        { position: previous.position, id: previous.id },
      ],
    }));
  }, [currentId, navigationId]);

  useEffect(() => {
    settleTrack(position, releaseVelocityRef.current);
    releaseVelocityRef.current = 0;
  }, [position, settleTrack]);

  /** 切换到相邻的图片；没有更多图片时回到原位 */
  const navigate = (direction: 1 | -1, velocity = 0) => {
    const next = getItemAt(direction);
    settleTrack(position, velocity);
    if (!next || !isPresent) return;
    directionRef.current = direction;
    releaseVelocityRef.current = velocity;
    onCurrentChange?.(next.id);
  };
  const navigateRef = useRef(navigate);
  useEffect(() => {
    navigateRef.current = navigate;
  });

  const swipeStartRef = useRef<number | null>(null);
  const getStride = () =>
    (surfaceRef.current?.clientWidth ?? window.innerWidth) + SLIDE_GAP;
  const horizontalSwipe: HorizontalSwipeHandlers | undefined = hasMultiple
    ? {
        onMove: (deltaX) => {
          if (swipeStartRef.current === null) {
            // 切换动画途中可以直接接住继续滑动
            trackAnimationRef.current?.stop();
            swipeStartRef.current = track.get();
          }
          const value = swipeStartRef.current - deltaX / getStride();
          const min = getItemAt(-1) ? position - 1 : position;
          const max = getItemAt(1) ? position + 1 : position;
          const bounded = Math.min(max, Math.max(min, value));
          track.set(bounded + (value - bounded) * 0.35);
        },
        onEnd: ({ velocityX, cancelled }) => {
          swipeStartRef.current = null;
          const offset = track.get() - position;
          const velocity = -velocityX / getStride();
          const isFlick = Math.abs(velocityX) > SWIPE_VELOCITY;
          const shouldNavigate =
            !cancelled &&
            (isFlick
              ? Math.sign(velocity) === Math.sign(offset)
              : Math.abs(offset) > SWIPE_DISTANCE_RATIO);
          if (shouldNavigate) navigate(offset > 0 ? 1 : -1, velocity);
          else settleTrack(position, velocity);
        },
      }
    : undefined;

  // 触控板横向滑动切换。在捕获阶段处理，避免同一次滑动被当作缩放
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface || !isPresent || !hasMultiple) return;
    const detectSwipe = createWheelSwipeDetector();
    let lastSwipeTime = -Infinity;
    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey || (controlsRef.current?.scale.get() ?? 1) > 1.001) {
        return;
      }
      const isHorizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      // 横向滑动末尾的零星纵向位移不当作缩放；真正的纵向滚动立即交给缩放
      const isSwipeNoise =
        event.timeStamp - lastSwipeTime < WHEEL_SWIPE_IDLE &&
        Math.abs(event.deltaY) < WHEEL_JITTER;
      if (!isHorizontal && !isSwipeNoise) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!isHorizontal) return;
      lastSwipeTime = event.timeStamp;
      const direction = detectSwipe(
        event.deltaX *
          (event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : 40),
        event.timeStamp
      );
      if (direction !== 0) navigateRef.current(direction);
    };
    const options = { capture: true, passive: false } as const;
    surface.addEventListener("wheel", handleWheel, options);
    return () => surface.removeEventListener("wheel", handleWheel, options);
  }, [hasMultiple, isPresent]);

  useEffect(() => {
    setIsExpanded(true);
  }, []);

  // 退场途中被重新打开时 Radix 不会再次自动聚焦
  useEffect(() => {
    if (isPresent) surfaceRef.current?.focus({ preventScroll: true });
  }, [isPresent]);

  usePreventScroll({ enabled: isPresent, ignoreTarget: ignoreButtonTarget });

  const handleKeyDown = (event: React.KeyboardEvent) => {
    const direction =
      event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const hasModifier = event.ctrlKey || event.metaKey || event.altKey;
    // 放大后方向键用于平移图片
    if (hasMultiple && direction !== 0 && !hasModifier && !isZoomed) {
      event.preventDefault();
      // 长按时等上一次切换过半再继续，避免图片一闪而过
      if (event.repeat && Math.abs(track.get() - position) > 0.5) return;
      navigate(direction);
      return;
    }
    if (controlsRef.current?.handleKey(event)) event.preventDefault();
  };

  const slides = new Map<number, LightboxItem>();
  for (const offset of [-1, 0, 1]) {
    const item = getItemAt(offset);
    if (item) slides.set(position + offset, item);
  }
  for (const passed of navigation.trail) {
    const item = items.find(({ id }) => id === passed.id);
    if (item && passed.position !== position) {
      slides.set(passed.position, item);
    }
  }

  const canGoPrevious = getItemAt(-1) !== undefined;
  const canGoNext = getItemAt(1) !== undefined;

  return (
    <Dialog.Content
      asChild
      forceMount
      aria-describedby={undefined}
      onOpenAutoFocus={(event) => {
        // 聚焦灯箱本身，不突出关闭按钮，按 Tab 仍会先到达它
        event.preventDefault();
        surfaceRef.current?.focus({ preventScroll: true });
      }}
      // 焦点由 ImageViewer 在关闭时立即交还给缩略图
      onCloseAutoFocus={(event) => event.preventDefault()}
      onKeyDown={handleKeyDown}
    >
      <motion.div
        ref={surfaceRef}
        className={cn(
          // Radix 弹窗会给 body 设置 pointer-events: none，这里需要显式恢复
          "pointer-events-auto fixed inset-0 z-50 touch-none select-none overflow-hidden outline-none",
          isZoomed
            ? "cursor-grab data-dragging:cursor-grabbing"
            : "cursor-zoom-out"
        )}
        onClick={(event) => event.stopPropagation()}
      >
        <Dialog.Title className="sr-only">
          {labels.lightbox(currentItem.alt)}
        </Dialog.Title>
        <motion.div
          aria-hidden
          className={cn(
            "absolute inset-0 bg-black/60 dark:bg-black/70",
            currentItem.overlayBlur && "backdrop-blur-sm",
            currentItem.overlayClassName
          )}
          style={{ opacity: overlayOpacity }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.4, ease: "easeOut" }}
        />

        <motion.div className="absolute inset-0" style={{ x: trackX }}>
          {[...slides].map(([slidePosition, item]) => {
            const active = slidePosition === position;
            return (
              <div
                key={`${slidePosition}:${item.id}`}
                aria-hidden={!active || undefined}
                className="absolute inset-y-0 flex w-full items-center justify-center"
                style={{
                  left: `calc(${slidePosition * 100}% + ${slidePosition * SLIDE_GAP}px)`,
                }}
              >
                <LightboxSlide
                  item={item}
                  active={active}
                  isPresent={isPresent}
                  morphIn={active && !isExpanded}
                  isExpanded={isExpanded}
                  revealThumbnail={item.id !== entryId}
                  reduceMotion={reduceMotion}
                  labels={labels}
                  surfaceRef={surfaceRef}
                  controlsRef={controlsRef}
                  horizontalSwipe={horizontalSwipe}
                  onClose={onClose}
                  onExited={() => safeToRemove?.()}
                  onZoomedChange={setIsZoomed}
                  onDismissProgress={(progress) => {
                    // 退场时遮罩由 exit 动画接管
                    if (isPresent) {
                      overlayOpacity.set(1 - progress * DISMISS_OVERLAY_FADE);
                    }
                  }}
                />
              </div>
            );
          })}
        </motion.div>

        <motion.div
          className="pointer-events-none absolute inset-0"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: FADE_DURATION, ease: "easeOut" }}
        >
          <Dialog.Close
            aria-label={labels.close}
            className={cn(
              lightboxButtonClassName,
              "top-[max(1rem,env(safe-area-inset-top))] right-[max(1rem,env(safe-area-inset-right))]"
            )}
          >
            <X aria-hidden className="size-5" />
          </Dialog.Close>

          {hasMultiple && (
            <>
              {/* 到头时用 aria-disabled 而不是 disabled，避免按钮失去焦点后键盘操作中断 */}
              <button
                type="button"
                aria-label={labels.previous}
                aria-disabled={!canGoPrevious || undefined}
                className={cn(
                  lightboxButtonClassName,
                  "left-[max(1rem,env(safe-area-inset-left))] max-sm:bottom-[max(1rem,env(safe-area-inset-bottom))] sm:top-1/2 sm:-translate-y-1/2"
                )}
                onClick={() => navigate(-1)}
              >
                <ChevronLeft aria-hidden className="size-5" />
              </button>
              <button
                type="button"
                aria-label={labels.next}
                aria-disabled={!canGoNext || undefined}
                className={cn(
                  lightboxButtonClassName,
                  "right-[max(1rem,env(safe-area-inset-right))] max-sm:bottom-[max(1rem,env(safe-area-inset-bottom))] sm:top-1/2 sm:-translate-y-1/2"
                )}
                onClick={() => navigate(1)}
              >
                <ChevronRight aria-hidden className="size-5" />
              </button>
              <div className="absolute inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] flex h-10 items-center justify-center">
                <span
                  aria-hidden
                  className="rounded-full bg-black/45 px-3 py-1 text-sm text-white/90 tabular-nums"
                >
                  {currentIndex + 1} / {items.length}
                </span>
                <span aria-live="polite" className="sr-only">
                  {labels.position(currentIndex + 1, items.length)}{" "}
                  {currentItem.alt}
                </span>
              </div>
            </>
          )}
        </motion.div>
      </motion.div>
    </Dialog.Content>
  );
}

interface LightboxPortalProps {
  items: LightboxItem[];
  /** 当前图片，为 null 时关闭灯箱 */
  currentId: string | null;
  loop?: boolean;
  labels: ImageViewerLabels;
  onCurrentChange?: (id: string) => void;
  onClose: () => void;
  onExitComplete: () => void;
}

/** 把灯箱挂载到 body，并处理打开、关闭与退场 */
function LightboxPortal({
  items,
  currentId,
  loop = false,
  labels,
  onCurrentChange,
  onClose,
  onExitComplete,
}: LightboxPortalProps) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted) return null;
  const isOpen = currentId !== null;

  return createPortal(
    // 使用 Radix Dialog 处理焦点范围与 Esc，嵌套在其他弹窗中时只关闭最上层
    <Dialog.Root
      open={isOpen}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <AnimatePresence onExitComplete={onExitComplete}>
        {isOpen && (
          <ImageLightbox
            key="lightbox"
            items={items}
            currentId={currentId}
            loop={loop}
            labels={labels}
            onCurrentChange={onCurrentChange}
            onClose={onClose}
          />
        )}
      </AnimatePresence>
    </Dialog.Root>,
    document.body
  );
}

interface ImageViewerGroupContextValue {
  /** 灯箱当前显示的图片，关闭时为 null */
  currentId: string | null;
  /** 需要隐藏缩略图的图片，退场动画结束后才清空 */
  hiddenId: string | null;
  /** 当前图片与它的前后两张，需要立即加载 */
  preloadIds: ReadonlySet<string>;
  labels: Partial<ImageViewerLabels> | undefined;
  setItem: (item: LightboxItem) => void;
  removeItem: (id: string) => void;
  open: (id: string) => void;
}

const ImageViewerGroupContext =
  createContext<ImageViewerGroupContextValue | null>(null);

/**
 * ImageViewer — 图片查看器组件
 *
 * 提供带灯箱（Lightbox）预览的图片展示，支持：
 * - 点击缩略图打开全屏灯箱，图片从缩略图位置展开，关闭时原路返回
 * - 灯箱内滚轮、触控板捏合、双指捏合与双击缩放，放大后可拖动，越界回弹
 * - 触屏下滑关闭；键盘 `+` / `-` / `0` / 方向键操作，`Esc` 关闭
 * - 缩略图悬浮缩放动效（可选）
 * - 图片加载骨架屏、加载失败占位符
 * - 支持 `string` URL 或 `Blob` 作为图片源
 * - 用 `ImageViewerGroup` 包裹多个 ImageViewer，即可在灯箱中左右切换
 *
 * 组件自身不带外边距，需要间距时通过 `wrapperClassName` 设置。
 *
 * @example
 * ```tsx
 * // 基本用法：提供宽高（或 aspectRatio），加载时不会引起页面跳动
 * <ImageViewer src="/photo.jpg" alt="示例图片" width={1200} height={800} />
 *
 * // 缩略图与高清图分离
 * <ImageViewer src="/photo-small.jpg" lightboxSrc="/photo.jpg" alt="示例图片" />
 *
 * // 禁用灯箱 + 限制最大尺寸
 * <ImageViewer src="/photo.jpg" enableLightbox={false} maxHeight={300} maxWidth="50%" />
 *
 * // 悬浮缩放 + 自定义灯箱圆角 + 平滑圆角
 * <ImageViewer
 *   src="/photo.jpg"
 *   rounded="2xl"
 *   lightboxRounded="2xl"
 *   smoothCorners
 *   hoverScale={1.03}
 *   overlayBlur
 * />
 * ```
 */
export function ImageViewer({
  src,
  lightboxSrc,
  alt,
  title,
  aspectRatio,
  width,
  height,
  rounded = "lg",
  lightboxRounded,
  smoothCorners = false,
  smoothCornerSmoothing = 0.7,
  wrapperClassName,
  className,
  lightboxClassName,
  overlayClassName,
  overlayBlur = false,
  lightboxPadding = DEFAULT_PADDING,
  enableLightbox = true,
  open: openProp,
  onOpenChange,
  maxHeight,
  maxWidth,
  hoverScale,
  hoverBounce,
  hoverDuration = 0.65,
  selectable = false,
  labels: labelsProp,
  loading = "lazy",
  style,
  onLoad,
  onError,
  ...props
}: ImageViewerProps) {
  const id = useId();
  const group = useContext(ImageViewerGroupContext);
  const labels = {
    ...DEFAULT_IMAGE_VIEWER_LABELS,
    ...group?.labels,
    ...labelsProp,
  };
  const [imageError, setImageError] = useState(false);
  const [imageLoading, setImageLoading] = useState(true);
  const [skeletonVisible, setSkeletonVisible] = useState(true);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [imageDimensions, setImageDimensions] =
    useState<ImageDimensions | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  // 灯箱从打开到退场结束期间隐藏缩略图，画面中始终只有一张图
  const [thumbnailHidden, setThumbnailHidden] = useState(false);
  const canHover = useHoverSupport();

  useEffect(() => {
    if (src instanceof Blob) {
      const url = URL.createObjectURL(src);
      setBlobUrl(url);
      return () => {
        URL.revokeObjectURL(url);
      };
    }
    setBlobUrl(null);
  }, [src]);

  const resolvedSrc = typeof src === "string" ? src : blobUrl || undefined;
  const hasSource =
    typeof src === "string" ? src.trim().length > 0 : src instanceof Blob;
  const currentImageDimensions =
    imageDimensions?.src === resolvedSrc ? imageDimensions : null;
  const paddingValue = Math.max(16, lightboxPadding);

  useEffect(() => {
    if (!resolvedSrc) return;
    setImageLoading(true);
    setSkeletonVisible(true);
    setImageError(false);
    setImageDimensions(null);

    // 图片可能在水合之前就已加载完成，此时不会再触发 onLoad / onError
    const image = imageRef.current;
    if (!image?.complete) return;
    setImageLoading(false);
    if (image.naturalWidth === 0) {
      setImageError(true);
    } else {
      setImageDimensions({
        src: resolvedSrc,
        width: image.naturalWidth,
        height: image.naturalHeight,
      });
    }
  }, [resolvedSrc]);

  const canPreview =
    enableLightbox && !imageError && currentImageDimensions !== null;
  const groupCurrentId = group?.currentId ?? null;
  const isOpen = group
    ? groupCurrentId === id
    : (openProp ?? uncontrolledOpen) && canPreview;

  const setOpen = useCallback(
    (next: boolean) => {
      if (openProp === undefined) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange, openProp]
  );
  const closeLightbox = useCallback(() => setOpen(false), [setOpen]);

  // 关闭后立即交还焦点，不等退场动画结束
  const wasOpenRef = useRef(false);
  const inGroup = group !== null;
  useEffect(() => {
    if (wasOpenRef.current === isOpen) return;
    wasOpenRef.current = isOpen;
    if (inGroup) onOpenChange?.(isOpen);
    else if (isOpen) setThumbnailHidden(true);
    // 组内切换到其他图片时灯箱仍然打开，焦点留在灯箱中
    if (!isOpen && groupCurrentId === null) {
      // 加载失败的图片没有按钮，把焦点放到它的提示上，不丢失键盘位置
      (triggerRef.current ?? anchorRef.current)?.focus({ preventScroll: true });
    }
  }, [groupCurrentId, inGroup, isOpen, onOpenChange]);

  const resolvedLightboxRounded = lightboxRounded ?? rounded;
  const lightboxItem = useMemo<LightboxItem | null>(
    () =>
      enableLightbox && hasSource
        ? {
            id,
            anchorRef,
            thumbnailRef: imageRef,
            src: resolvedSrc,
            highResSrc: lightboxSrc,
            alt,
            title,
            dimensions: currentImageDimensions,
            failed: imageError,
            padding: paddingValue,
            rounded: resolvedLightboxRounded,
            smoothCorners,
            smoothCornerSmoothing,
            imageClassName: lightboxClassName,
            overlayClassName,
            overlayBlur,
            selectable,
          }
        : null,
    [
      alt,
      currentImageDimensions,
      enableLightbox,
      hasSource,
      id,
      imageError,
      lightboxClassName,
      lightboxSrc,
      overlayBlur,
      overlayClassName,
      paddingValue,
      resolvedLightboxRounded,
      resolvedSrc,
      selectable,
      smoothCornerSmoothing,
      smoothCorners,
      title,
    ]
  );

  const setGroupItem = group?.setItem;
  const removeGroupItem = group?.removeItem;
  useEffect(() => {
    if (lightboxItem) setGroupItem?.(lightboxItem);
    else removeGroupItem?.(id);
  }, [id, lightboxItem, removeGroupItem, setGroupItem]);
  useEffect(() => () => removeGroupItem?.(id), [id, removeGroupItem]);

  const isThumbnailHidden =
    isOpen || (group ? group.hiddenId === id : thumbnailHidden);

  const shouldSmoothInlineCorners =
    smoothCorners && canUseSmoothCorners(rounded);
  const inlineSmoothCornerRadius = smoothCornerRadii[rounded];
  const inlineRoundedClass = roundedClasses[rounded];

  if (!hasSource) {
    return (
      <SmoothCorners
        asChild
        radius={inlineSmoothCornerRadius}
        smoothing={smoothCornerSmoothing}
        disabled={!shouldSmoothInlineCorners}
      >
        <span
          ref={anchorRef}
          className={cn(
            "inline-block w-full border border-dashed border-muted-foreground/30 bg-muted/20 p-4 text-center text-sm text-muted-foreground",
            inlineRoundedClass,
            wrapperClassName
          )}
        >
          {labels.emptySource(alt)}
        </span>
      </SmoothCorners>
    );
  }

  if (imageError && resolvedSrc) {
    return (
      <SmoothCorners
        asChild
        radius={inlineSmoothCornerRadius}
        smoothing={smoothCornerSmoothing}
        disabled={!shouldSmoothInlineCorners}
      >
        <span
          ref={anchorRef}
          tabIndex={-1}
          className={cn(
            "inline-flex w-full flex-col items-center justify-center outline-none border border-muted-foreground/20 bg-muted/10 p-8 text-center",
            inlineRoundedClass,
            wrapperClassName
          )}
        >
          <ImageIcon className="mb-3 h-12 w-12 text-muted-foreground/40" />
          <span className="mb-1 block text-sm font-medium text-muted-foreground/70">
            {labels.loadError}
          </span>
          {alt && (
            <span className="block text-xs text-muted-foreground/50">
              {alt}
            </span>
          )}
          <span className="mt-2 block max-w-full font-mono text-xs break-all text-muted-foreground/40">
            {resolvedSrc}
          </span>
        </span>
      </SmoothCorners>
    );
  }

  const reserved = getReservedSize(aspectRatio, width, height);
  const sizeStyle: React.CSSProperties = {
    maxHeight: formatSize(maxHeight),
    maxWidth: formatSize(maxWidth),
    ...(style?.width !== undefined && { width: style.width }),
    ...(style?.height !== undefined && { height: style.height }),
  };

  const frameClassName = cn(
    "relative inline-block max-w-full text-left align-top",
    // 占位尺寸使用百分比宽度，外层必须先占满可用宽度
    imageLoading && "w-full",
    inlineRoundedClass
  );
  const hoverMotion = {
    whileHover:
      canHover && hoverScale != null
        ? {
            scale: hoverScale,
            transition: {
              type: "spring" as const,
              bounce: hoverBounce ?? 0.25,
              duration: hoverDuration,
            },
          }
        : undefined,
    transition:
      hoverScale != null
        ? {
            type: "spring" as const,
            bounce: hoverBounce ?? 0.25,
            duration: hoverDuration,
          }
        : undefined,
  };

  const inlineContent = (
    <>
      {skeletonVisible && (
        <SmoothCorners
          asChild
          radius={inlineSmoothCornerRadius}
          smoothing={smoothCornerSmoothing}
          disabled={!shouldSmoothInlineCorners}
        >
          <motion.span
            aria-hidden
            initial={false}
            animate={{ opacity: imageLoading ? 1 : 0 }}
            transition={{ duration: 0.4, ease: "easeOut" }}
            onAnimationComplete={() => {
              if (!imageLoading) setSkeletonVisible(false);
            }}
            className={cn(
              "block max-w-full",
              imageLoading && reserved.className,
              inlineRoundedClass,
              className,
              // 加载中与图片使用同一套尺寸；加载完成后贴合图片的实际大小
              "pointer-events-none absolute top-0 left-0 z-1 overflow-hidden",
              !imageLoading && "h-full w-full"
            )}
            style={
              imageLoading ? { ...reserved.style, ...sizeStyle } : undefined
            }
          >
            <span className="block h-full w-full animate-pulse bg-accent motion-reduce:animate-none" />
          </motion.span>
        </SmoothCorners>
      )}
      {resolvedSrc ? (
        <SmoothCorners
          asChild
          radius={inlineSmoothCornerRadius}
          smoothing={smoothCornerSmoothing}
          disabled={!shouldSmoothInlineCorners}
        >
          <img
            ref={imageRef}
            src={resolvedSrc}
            alt={alt || ""}
            title={title}
            width={width}
            height={height}
            draggable={selectable}
            className={cn(
              // 同时限制宽高时保持图片比例，不拉伸变形
              "block h-auto max-w-full object-cover",
              imageLoading && reserved.className,
              !selectable && "select-none",
              inlineRoundedClass,
              className
            )}
            style={{
              ...(imageLoading && reserved.style),
              ...sizeStyle,
              opacity: imageLoading || isThumbnailHidden ? 0 : 1,
              filter: imageLoading ? "blur(6px)" : "none",
              // 只用于加载完成时的淡入，灯箱开关时需要立即隐藏或显示
              transition: skeletonVisible
                ? "opacity 0.4s ease-out, filter 0.4s ease-out"
                : undefined,
              ...(!selectable && { WebkitTouchCallout: "none" }),
              ...style,
            }}
            // 组内即将查看的图片可能还没有滚动到可视区域，提前加载
            loading={group?.preloadIds.has(id) ? "eager" : loading}
            onLoad={(event) => {
              setImageDimensions({
                src: resolvedSrc,
                width: event.currentTarget.naturalWidth,
                height: event.currentTarget.naturalHeight,
              });
              setImageLoading(false);
              onLoad?.(event);
            }}
            onError={(event) => {
              setImageError(true);
              setImageLoading(false);
              setImageDimensions(null);
              onError?.(event);
            }}
            {...props}
          />
        </SmoothCorners>
      ) : (
        // Blob 地址生成之前的占位，尺寸与加载中的图片一致
        <span
          className={cn("block max-w-full", reserved.className, className)}
          style={{ ...reserved.style, ...sizeStyle }}
        />
      )}
    </>
  );

  return (
    <MotionConfig reducedMotion="user">
      <span
        ref={anchorRef}
        className={cn("inline-block w-full", wrapperClassName)}
      >
        <SmoothCorners
          asChild
          radius={inlineSmoothCornerRadius}
          smoothing={smoothCornerSmoothing}
          disabled={!shouldSmoothInlineCorners}
        >
          {enableLightbox ? (
            <motion.button
              ref={triggerRef}
              type="button"
              aria-label={labels.open(alt)}
              aria-haspopup="dialog"
              aria-disabled={!canPreview || undefined}
              className={cn(
                "group bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                frameClassName,
                canPreview ? "cursor-zoom-in" : "cursor-default"
              )}
              {...hoverMotion}
              whileTap={
                hoverScale != null
                  ? {
                      scale: 0.97,
                      transition: {
                        type: "spring",
                        bounce: 0,
                        duration: hoverDuration * 0.5,
                      },
                    }
                  : undefined
              }
              onClick={() => {
                if (!canPreview) return;
                if (group) group.open(id);
                else setOpen(true);
              }}
            >
              {inlineContent}
            </motion.button>
          ) : (
            <motion.span
              className={cn("group", frameClassName)}
              {...hoverMotion}
            >
              {inlineContent}
            </motion.span>
          )}
        </SmoothCorners>
      </span>

      {!group && (
        <LightboxPortal
          items={lightboxItem ? [lightboxItem] : []}
          currentId={isOpen ? id : null}
          labels={labels}
          onClose={closeLightbox}
          onExitComplete={() => setThumbnailHidden(false)}
        />
      )}
    </MotionConfig>
  );
}

/** ImageViewerGroup 组件的属性 */
export interface ImageViewerGroupProps {
  /** 任意布局，其中的 ImageViewer 按页面顺序组成一组 */
  children: React.ReactNode;
  /**
   * 切换到最后一张后是否回到第一张
   * @default false
   */
  loop?: boolean;
  /**
   * 灯箱当前显示第几张（受控），从 0 开始，`null` 表示关闭。
   * 只计算有图片地址且启用了灯箱的 ImageViewer；不传时由组件自行管理
   */
  index?: number | null;
  /** 打开、切换或关闭灯箱时的回调，关闭时参数为 `null` */
  onIndexChange?: (index: number | null) => void;
  /**
   * 界面文案（用于国际化），同时作为组内所有 ImageViewer 的默认文案；
   * 未传入的字段使用 `DEFAULT_IMAGE_VIEWER_LABELS`
   */
  labels?: Partial<ImageViewerLabels>;
}

/** 按页面中的先后顺序排列，与挂载顺序无关 */
const sortByDocumentOrder = (items: LightboxItem[]) =>
  [...items].sort((a, b) => {
    const from = a.anchorRef.current;
    const to = b.anchorRef.current;
    if (!from || !to || from === to) return 0;
    return from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING
      ? -1
      : 1;
  });

/**
 * ImageViewerGroup — 让多个 ImageViewer 共用一个灯箱，可以左右切换
 *
 * - 左右按钮、键盘 `←` / `→`、左右滑动（触屏与鼠标）、触控板横向滑动切换
 * - 放大后拖动与方向键用于平移，缩小后恢复切换
 * - 关闭时回到当前图片对应的缩略图；缩略图在屏幕外时会先滚动到可视区域
 * - 自身不渲染任何元素，不影响布局
 *
 * @example
 * ```tsx
 * <ImageViewerGroup>
 *   <div className="grid grid-cols-3 gap-3">
 *     <ImageViewer src="/a.jpg" alt="A" />
 *     <ImageViewer src="/b-small.jpg" lightboxSrc="/b.jpg" alt="B" />
 *     <ImageViewer src="/c.jpg" alt="C" />
 *   </div>
 * </ImageViewerGroup>
 *
 * // 从外部打开第 3 张
 * const [index, setIndex] = useState<number | null>(null);
 * <ImageViewerGroup index={index} onIndexChange={setIndex}>…</ImageViewerGroup>
 * ```
 */
export function ImageViewerGroup({
  children,
  loop = false,
  index,
  onIndexChange,
  labels,
}: ImageViewerGroupProps) {
  const [items, setItems] = useState<LightboxItem[]>([]);
  const [uncontrolledId, setUncontrolledId] = useState<string | null>(null);
  const [hiddenId, setHiddenId] = useState<string | null>(null);

  const currentIndex =
    index === undefined
      ? items.findIndex((item) => item.id === uncontrolledId)
      : (index ?? -1);
  const currentId = items[currentIndex]?.id ?? null;

  const latestRef = useRef({ items, index, onIndexChange });
  useEffect(() => {
    latestRef.current = { items, index, onIndexChange };
  });

  const changeCurrent = useCallback(
    (id: string | null, ordered = latestRef.current.items) => {
      const latest = latestRef.current;
      if (latest.index === undefined) setUncontrolledId(id);
      latest.onIndexChange?.(
        id === null ? null : ordered.findIndex((item) => item.id === id)
      );
    },
    []
  );
  const close = useCallback(() => changeCurrent(null), [changeCurrent]);

  const setItem = useCallback((item: LightboxItem) => {
    setItems((previous) =>
      previous.some(({ id }) => id === item.id)
        ? previous.map((existing) => (existing.id === item.id ? item : existing))
        : sortByDocumentOrder([...previous, item])
    );
  }, []);
  const removeItem = useCallback((id: string) => {
    setItems((previous) => previous.filter((item) => item.id !== id));
  }, []);
  const open = useCallback(
    (id: string) => {
      // 图片可能在挂载后调整过顺序，打开时重新排列
      const ordered = sortByDocumentOrder(latestRef.current.items);
      setItems(ordered);
      changeCurrent(id, ordered);
    },
    [changeCurrent]
  );

  // 正在查看的图片被移除时关闭灯箱
  useEffect(() => {
    if (uncontrolledId !== null && currentId === null) close();
  }, [close, currentId, uncontrolledId]);

  // 关闭后保留到退场动画结束，由 onExitComplete 清空
  useEffect(() => {
    if (currentId !== null) setHiddenId(currentId);
  }, [currentId]);

  const preloadIds = useMemo(() => {
    const ids = new Set<string>();
    if (currentId === null) return ids;
    for (const offset of [-1, 0, 1]) {
      const target = currentIndex + offset;
      const item =
        items[loop ? (target + items.length) % items.length : target];
      if (item) ids.add(item.id);
    }
    return ids;
  }, [currentId, currentIndex, items, loop]);

  const context = useMemo<ImageViewerGroupContextValue>(
    () => ({
      currentId,
      hiddenId,
      preloadIds,
      labels,
      setItem,
      removeItem,
      open,
    }),
    [currentId, hiddenId, labels, open, preloadIds, removeItem, setItem]
  );

  return (
    <ImageViewerGroupContext.Provider value={context}>
      {children}
      <MotionConfig reducedMotion="user">
        <LightboxPortal
          items={items}
          currentId={currentId}
          loop={loop}
          labels={{ ...DEFAULT_IMAGE_VIEWER_LABELS, ...labels }}
          onCurrentChange={changeCurrent}
          onClose={close}
          onExitComplete={() => setHiddenId(null)}
        />
      </MotionConfig>
    </ImageViewerGroupContext.Provider>
  );
}
