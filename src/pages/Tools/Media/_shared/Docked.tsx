import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";
import { cn } from "@/lib/utils";

/** The title bar covers the top 44px. Selection controls below it must stay clickable. */
const TOP = 44;
/** In a lower window it would take the place of what it is there to help with. */
const LEAST = 600;

/**
 * Something that is needed while working further down the page: scrolled away, it stays at the top in a
 * lower form. It is the same element in both places, so nothing in it starts over, and its own place is
 * kept, so the page does not move.
 */
export function Docked({ children }: { children: (docked: boolean, back: () => void) => ReactNode }) {
  const holder = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotionPreference();
  const [box, setBox] = useState<{ left: number; width: number; height: number } | null>(null);
  const docked = box !== null;
  const natural = useRef(0);
  useLayoutEffect(() => {
    if (docked) return;
    const measure = () => { natural.current = inner.current!.offsetHeight; };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(inner.current!);
    return () => observer.disconnect();
  }, [docked]);
  useLayoutEffect(() => {
    const element = holder.current!;
    let away = false;
    const place = () => {
      const { left, width } = element.getBoundingClientRect();
      setBox(previous => !away || window.innerHeight < LEAST ? null
        : previous?.left === left && previous.width === width ? previous : { left, width, height: natural.current });
    };
    // Not before the panel it is part of has gone as well: it would cover what else is in there.
    const seen = new IntersectionObserver(([entry]) => {
      away = !entry.isIntersecting && entry.boundingClientRect.bottom <= TOP;
      place();
    }, { rootMargin: `-${TOP}px 0px 0px 0px` });
    seen.observe(element.closest("[data-slot=tool-panel]") ?? element);
    const sized = new ResizeObserver(place);
    sized.observe(element);
    window.addEventListener("resize", place);
    return () => { seen.disconnect(); sized.disconnect(); window.removeEventListener("resize", place); };
  }, []);
  const back = useCallback(() => holder.current?.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" }), [reduce]);
  return <div ref={holder} style={docked ? { height: box.height } : undefined}>
    <div ref={inner} data-testid="docked" data-docked={docked || undefined}
      className={cn(docked && "fixed z-30 rounded-xl border bg-card px-4 pt-2 pb-2.5 shadow-lg motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-3 motion-safe:duration-200")}
      style={docked ? { top: TOP, left: box.left - 16, width: box.width + 32 } : undefined}>{children(docked, back)}</div>
  </div>;
}
