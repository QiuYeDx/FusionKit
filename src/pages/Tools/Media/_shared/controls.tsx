import { type ComponentProps, type ComponentPropsWithoutRef, type CSSProperties, type ReactNode } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";
import { cn } from "@/lib/utils";
import { StudioTaskQueueRow } from "../../Subtitle/SubtitleStudio/StudioTaskQueue";
import "./media.css";

/**
 * A spring that feels like `seconds` long but keeps its speed when its goal changes midway, which
 * Motion's own duration springs do not: zooming twice in a row must not stutter.
 */
export function springFor(seconds: number, bounce = 0) {
  const frequency = (2 * Math.PI) / (seconds * 1.2);
  return { type: "spring", stiffness: frequency ** 2, damping: 2 * (1 - bounce) * frequency, mass: 1, restDelta: 0.05, restSpeed: 1 } as const;
}
export const MOVE = springFor(0.32);
export const FADE = { duration: 0.18, ease: [0.25, 0.1, 0.25, 1] } as const;

/** A range input in the media tools' look; `input` gives it the colour of an input device's wave. */
export function MediaSlider({ tone, className, style, value, min = 0, max = 200, ...props }: Omit<ComponentProps<"input">, "type" | "value" | "min" | "max"> & {
  value: number; min?: number; max?: number; tone?: "input";
}) {
  // The thumb's centre stops half its width short of either end; so does the fill.
  const part = (value - min) / (max - min || 1);
  return <input {...props} type="range" min={min} max={max} value={value} className={cn("media-slider", tone && "media-slider-input", className)}
    style={{ ...style, "--slider-fill": `calc(${part * 100}% + ${(0.5 - part) * 14}px)` } as CSSProperties} />;
}

/** A job's bar: it glides between the few numbers a second the job reports. */
export function JobBar({ value, label }: { value: number; label: string }) {
  const reduce = useReducedMotionPreference();
  return <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value)}
    className="h-1 overflow-hidden rounded-full bg-[color-mix(in_oklab,var(--foreground)_12%,var(--card))]">
    <motion.div className="h-full origin-left rounded-full bg-[var(--tool-media)]" initial={false} animate={{ scaleX: Math.max(0.015, value / 100) }}
      transition={reduce ? { duration: 0 } : { duration: 0.45, ease: "easeOut" }} />
  </div>;
}

/** A tick that draws itself once, where a finished job reports. */
export function DoneMark() {
  const reduce = useReducedMotionPreference();
  return <svg aria-hidden viewBox="0 0 16 16" className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <motion.circle cx="8" cy="8" r="6.25" initial={reduce ? false : { pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.4, ease: "easeOut" }} />
    <motion.path d="m5.4 8.2 1.8 1.8 3.4-3.8" initial={reduce ? false : { pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.25, delay: 0.28, ease: "easeOut" }} />
  </svg>;
}

/** Keys and what they do, in one quiet line. */
export function ShortcutHints({ items, children }: { items: [keys: string[], label: string][]; children?: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 py-1.5 text-[11px] text-muted-foreground">
    {items.map(([keys, label]) => <span key={label} className="flex items-center gap-1.5">
      <span className="flex gap-0.5">{keys.map(key => <kbd key={key} className="media-kbd">{key}</kbd>)}</span>{label}
    </span>)}
    {children && <span className="ml-auto">{children}</span>}
  </div>;
}

/** What a file opened, coming in where the file was asked for. */
export function Arrive({ children }: { children: ReactNode }) {
  const reduce = useReducedMotionPreference();
  return <motion.div className="flex min-w-0 flex-col gap-3" initial={{ opacity: 0, y: reduce ? 0 : 10 }} animate={{ opacity: 1, y: 0 }}
    transition={{ ...MOVE, opacity: { ...FADE, duration: 0.22 } }}>{children}</motion.div>;
}

/** One of several things that take the same place: what leaves fades out where it was and cannot be used. */
export function Swap({ id, children, className, testId, ...rest }: ComponentPropsWithoutRef<typeof motion.div> & { id: string; testId?: string }) {
  return <AnimatePresence mode="popLayout" initial={false}>
    <Swapped key={id} className={className} testId={testId} {...rest}>{children}</Swapped>
  </AnimatePresence>;
}
function Swapped({ children, className, testId, ref, ...rest }: ComponentProps<typeof motion.div> & { testId?: string }) {
  const present = useIsPresent();
  const reduce = useReducedMotionPreference();
  return <motion.div ref={ref} {...rest} data-testid={present ? testId : undefined} inert={!present} aria-hidden={!present || undefined} className={className}
    initial={{ opacity: 0, y: reduce ? 0 : 4 }} animate={{ opacity: 1, y: 0 }}
    exit={{ opacity: 0, y: reduce ? 0 : -4, transition: { ...FADE, duration: 0.12 } }} transition={FADE}>{children}</motion.div>;
}

/** An entry of a row of buttons that changes with the state: it grows in, and its neighbours glide aside. */
export function RowItem({ children, className, ref, ...rest }: ComponentProps<typeof motion.div>) {
  const present = useIsPresent();
  const reduce = useReducedMotionPreference();
  return <motion.div ref={ref} {...rest} layout={reduce ? false : "position"} inert={!present} aria-hidden={!present || undefined} className={className}
    initial={{ opacity: 0, scale: reduce ? 1 : 0.94 }} animate={{ opacity: 1, scale: 1 }}
    exit={{ opacity: 0, scale: reduce ? 1 : 0.96, transition: { ...FADE, duration: 0.12 } }}
    transition={{ ...FADE, layout: MOVE, scale: MOVE }}>{children}</motion.div>;
}

const MotionRow = motion.create(StudioTaskQueueRow);
/**
 * A queue row inside AnimatePresence: it opens its own space, so the rows below and the panel's edge
 * move with it, and closes it again. `-4` gives back the list's gap at the end of the way out.
 */
export function TaskRow({ className, still, ...props }: ComponentProps<typeof MotionRow> & {
  /** Long lists change at once: a hundred rows growing together show nothing and cost a lot. */
  still?: boolean;
}) {
  const present = useIsPresent();
  const reduce = useReducedMotionPreference() || still;
  const closed = reduce ? { opacity: 0 } : { opacity: 0, height: 0, paddingTop: 0, paddingBottom: 0, marginBottom: -4 };
  return <MotionRow {...props} inert={!present} className={cn(className, !present && "pointer-events-none")}
    initial={{ ...closed, overflow: "hidden" }}
    animate={{ opacity: 1, height: "auto", paddingTop: 8, paddingBottom: 8, marginBottom: 0, overflow: "hidden", transitionEnd: { overflow: "visible" } }}
    exit={{ ...closed, overflow: "hidden", transition: reduce ? { duration: 0.12 } : { ...MOVE, opacity: { ...FADE, duration: 0.14 } } }}
    transition={reduce ? { duration: 0.15 } : { ...MOVE, opacity: { ...FADE, delay: 0.05 } }} />;
}
