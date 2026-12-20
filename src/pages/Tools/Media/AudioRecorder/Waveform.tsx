import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import type { RecorderController } from "@/services/audio-recorder/controller";

const BAR = 3;
const STEP = 5;
const METER_FLOOR_DB = -60;

/** A peak (0..1) on a decibel scale from -60 dB to 0 dB, as a 0..1 fill. */
export function meterFill(peak: number): number {
  if (!(peak > 0)) return 0;
  return Math.min(1, Math.max(0, (20 * Math.log10(peak) - METER_FLOOR_DB) / -METER_FLOOR_DB));
}

/**
 * The last seconds of the recording as bars that run to the left: the left channel above the middle,
 * the right one below it, so a missing side is seen at once. Quiet is a row of dots. It is drawn on a
 * canvas from the controller's own peaks, so fifteen updates a second render no React component.
 */
export function Waveform({ controller, live, className, role }: { role?: 0 | 1; controller: RecorderController; live: boolean; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const draw = () => {
      const { width, height } = canvas.getBoundingClientRect();
      const scale = window.devicePixelRatio || 1;
      const [w, h] = [Math.round(width * scale), Math.round(height * scale)];
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.clearRect(0, 0, width, height);
      context.fillStyle = getComputedStyle(canvas).color;
      const peaks = role === undefined ? controller.getWaveform().peaks : controller.getDualPeaks();
      const middle = height / 2;
      const reach = middle - 1;
      const count = Math.floor(width / STEP);
      for (let i = 0; i < count; i++) {
        const peak = peaks[peaks.length - 1 - i];
        const x = width - BAR - i * STEP;
        const up = Math.max(BAR / 2, meterFill(peak?.[role ?? 0] ?? 0) * reach);
        const down = Math.max(BAR / 2, meterFill(peak?.[role ?? 1] ?? 0) * reach);
        context.globalAlpha = peak ? 1 : 0.25;
        context.beginPath();
        context.roundRect(x, middle - up, BAR, up + down, BAR / 2);
        context.fill();
      }
      context.globalAlpha = 1;
    };
    draw();
    const stop = controller.subscribeLevel(draw);
    const resize = new ResizeObserver(draw);
    resize.observe(canvas);
    // The colour comes from the theme, which changes without a resize.
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => { stop(); resize.disconnect(); theme.disconnect(); };
  }, [controller, live, role]);
  return <canvas ref={ref} aria-hidden data-testid="recorder-waveform" className={cn("block h-20 w-full", live ? "text-foreground/80" : "text-muted-foreground/50", className)} />;
}
