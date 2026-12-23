import { useEffect, useRef } from "react";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";
import { cn } from "@/lib/utils";
import type { RecorderController } from "@/services/audio-recorder/controller";

const BAR = 3;
const STEP = 5;
const METER_FLOOR_DB = -60;
/** How long the last wave takes to sink back to the dots when a recording ends. */
const SETTLE_MS = 420;

/** A peak (0..1) on a decibel scale from -60 dB to 0 dB, as a 0..1 fill. */
export function meterFill(peak: number): number {
  if (!(peak > 0)) return 0;
  return Math.min(1, Math.max(0, (20 * Math.log10(peak) - METER_FLOOR_DB) / -METER_FLOOR_DB));
}

/**
 * The last seconds of the recording as bars that run to the left: the left channel above the middle,
 * the right one below it, so a missing side is seen at once. Quiet is a row of dots. It is drawn on a
 * canvas from the controller's own peaks, so the updates render no React component. Those come about
 * fifteen times a second; between two of them the wave keeps moving and the newest bar grows, so it
 * flows at the screen's own rate instead of jumping a bar at a time.
 */
export function Waveform({ controller, live, className, role }: { role?: 0 | 1; controller: RecorderController; live: boolean; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const reduce = useReducedMotionPreference();
  /** Survives the change of `live`, which is when it is needed. */
  const shown = useRef<(readonly [number, number])[]>([]);
  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const read = () => role === undefined ? controller.getWaveform().peaks : controller.getDualPeaks();
    let arrived = performance.now();
    let interval = 66;
    let ended = read().length === 0 && shown.current.length > 0 && !reduce ? arrived : null;
    let pending = 0;
    const draw = (now: number) => {
      pending = 0;
      const { width, height } = canvas.getBoundingClientRect();
      const scale = window.devicePixelRatio || 1;
      const [w, h] = [Math.round(width * scale), Math.round(height * scale)];
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.clearRect(0, 0, width, height);
      const style = getComputedStyle(canvas);
      const mark = style.getPropertyValue("--tool-media") || style.color;
      context.fillStyle = style.color;
      const progress = live && !reduce ? Math.min(1, Math.max(0, (now - arrived) / interval)) : 1;
      const sink = ended === null ? 1 : (1 - Math.min(1, (now - ended) / SETTLE_MS)) ** 3;
      if (ended !== null && now - ended >= SETTLE_MS) { ended = null; shown.current = []; }
      const peaks = shown.current;
      const middle = height / 2;
      const reach = middle - 1;
      const count = Math.ceil(width / STEP) + 1;
      const slide = peaks.length ? (1 - progress) * STEP : 0;
      for (let i = 0; i < count; i++) {
        const peak = peaks[peaks.length - 1 - i];
        const x = width - BAR - i * STEP + slide;
        const grown = (i === 0 ? progress : 1) * sink;
        const up = Math.max(BAR / 2, meterFill(peak?.[role ?? 0] ?? 0) * reach * grown);
        const down = Math.max(BAR / 2, meterFill(peak?.[role ?? 1] ?? 0) * reach * grown);
        context.globalAlpha = peak ? 0.25 + 0.75 * sink : 0.25;
        context.beginPath();
        context.roundRect(x, middle - up, BAR, up + down, BAR / 2);
        context.fill();
      }
      // A line where the user set a mark, running along with the wave.
      context.globalAlpha = sink;
      context.fillStyle = mark;
      for (let i = 0; i < Math.min(count, peaks.length); i++) if (controller.isMarked(peaks[peaks.length - 1 - i])) {
        const x = width - BAR - i * STEP + slide + BAR / 2;
        context.fillRect(x - 0.75, 0, 1.5, height);
        context.beginPath();
        context.moveTo(x, 0); context.lineTo(x + 8, 4); context.lineTo(x, 8);
        context.fill();
      }
      context.globalAlpha = 1;
      if (progress < 1 || ended !== null) schedule();
    };
    const schedule = () => { pending ||= requestAnimationFrame(draw); };
    const update = () => {
      const now = performance.now();
      const peaks = read();
      if (peaks.length) {
        // The real pace of the updates, so the wave neither waits for the next one nor is overtaken by it.
        interval += (Math.min(160, Math.max(30, now - arrived)) - interval) * 0.2;
        arrived = now;
        shown.current = peaks.slice(-400);
        ended = null;
      } else if (shown.current.length && ended === null) {
        if (reduce) shown.current = []; else ended = now;
      }
      schedule();
    };
    if (read().length) shown.current = read().slice(-400);
    draw(arrived);
    const stop = controller.subscribeLevel(update);
    const resize = new ResizeObserver(() => draw(performance.now()));
    resize.observe(canvas);
    // The colour comes from the theme, which changes without a resize.
    const theme = new MutationObserver(schedule);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => { stop(); resize.disconnect(); theme.disconnect(); cancelAnimationFrame(pending); };
  }, [controller, live, role, reduce]);
  return <canvas ref={ref} aria-hidden data-testid="recorder-waveform" className={cn("media-wave-fade block h-20 w-full", live ? "text-foreground/80" : "text-muted-foreground/50", className)} />;
}
