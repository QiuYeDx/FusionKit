import { type ReactNode, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion } from "motion/react";
import { cropOf, partOf, pull, turned, unturned, WHOLE, type Crop, type Handle, type Look, type Picture, type Rect } from "@/media-editing/look";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";
import { FADE, springFor } from "../_shared/controls";

const HANDLES: Handle[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
/** Room around the picture for the handles while it is being cropped. */
const INSET = 14;
const TURN = springFor(0.42);

/**
 * The picture as it will be saved. Its crop, turn and mirror are only ways to look at the same frame, so
 * they follow the hand at once, for the still and the running video alike. While cropping, all of it is shown.
 */
export function Stage({ picture, look, cropping, ratio, onCrop, onDone, children }: {
  picture: Picture; look: Look; cropping: boolean;
  /** Width over height in parts of the turned picture, when the shape is held. */
  ratio: number | null;
  /** `done` once the hand lets go. */
  onCrop: (crop: Crop | null, done: boolean) => void; onDone: () => void; children: ReactNode;
}) {
  const reduce = useReducedMotionPreference();
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = box.current!;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // Always the short way round, also from 270 to 0.
  const angle = useRef(look.rotate as number);
  angle.current += ((look.rotate - angle.current) % 360 + 540) % 360 - 180;

  const shape = picture.width * picture.aspect / picture.height;
  const base = { width: Math.min(size.width, size.height * shape), height: Math.min(size.height, size.width / shape) };
  const seen = cropping ? WHOLE : partOf(look.crop, picture);
  const sideways = look.rotate % 180 !== 0;
  const across = (sideways ? seen.height * base.height : seen.width * base.width) || 1, down = (sideways ? seen.width * base.width : seen.height * base.height) || 1;
  const space = cropping ? INSET * 2 : 0;
  const scale = Math.max(0.01, Math.min((size.width - space) / across, (size.height - space) / down));
  const radians = look.rotate * Math.PI / 180;
  const off = { x: (seen.x + seen.width / 2 - 0.5) * base.width * scale, y: (seen.y + seen.height / 2 - 0.5) * base.height * scale };
  const turnedOff = { x: off.x * Math.cos(radians) - off.y * Math.sin(radians), y: off.x * Math.sin(radians) + off.y * Math.cos(radians) };
  const side = look.flip ? -1 : 1;
  const cut = [seen.y, 1 - seen.x - seen.width, 1 - seen.y - seen.height, seen.x].map(n => (Math.max(0, n) * 100).toFixed(3) + "%").join(" ");
  const ready = size.width > 0;
  return <div ref={box} data-testid="trim-stage" className="absolute inset-0 overflow-hidden">
    {ready && <motion.div className="absolute" style={{ width: base.width, height: base.height, left: (size.width - base.width) / 2, top: (size.height - base.height) / 2 }} initial={false}
      animate={{ x: -turnedOff.x * side, y: -turnedOff.y, scaleX: scale * side, scaleY: scale, rotate: angle.current, clipPath: `inset(${cut})` }}
      transition={reduce ? { duration: 0 } : { ...TURN, restDelta: 0.001, clipPath: { ...FADE, duration: 0.28 } }}>
      {children}
    </motion.div>}
    <AnimatePresence>
      {cropping && ready && <motion.div key="crop" initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { ...FADE, delay: reduce ? 0 : 0.12 } }} exit={{ opacity: 0, transition: { duration: 0.1 } }}
        className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ width: across * scale, height: down * scale }}>
        <Cropper picture={picture} look={look} ratio={ratio} onCrop={onCrop} onDone={onDone} />
      </motion.div>}
    </AnimatePresence>
  </div>;
}

function Cropper({ picture, look, ratio, onCrop, onDone }: { picture: Picture; look: Look; ratio: number | null; onCrop: (crop: Crop | null, done: boolean) => void; onDone: () => void }) {
  const { t } = useTranslation("recorder");
  const reduce = useReducedMotionPreference();
  const surface = useRef<HTMLDivElement>(null);
  const drag = useRef<{ handle: Handle | null; rect: Rect; x: number; y: number; last: Crop | null } | null>(null);
  const [held, setHeld] = useState(false);
  const rect = turned(partOf(look.crop, picture), look);
  const sideways = look.rotate % 180 !== 0;
  const least = { width: 64 / (sideways ? picture.height : picture.width), height: 64 / (sideways ? picture.width : picture.height) };
  const back = (next: Rect) => cropOf(unturned(next, look), picture);
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !e.isPrimary) return;
    // The handles own the gesture. Chromium can otherwise start a native drag of the selection
    // after the first move and send pointercancel before the edge reaches the pointer.
    e.preventDefault();
    e.stopPropagation();
    drag.current = { handle: ((e.target as HTMLElement).dataset.handle as Handle) ?? null, rect, x: e.clientX, y: e.clientY, last: look.crop };
    setHeld(true);
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus({ preventScroll: true });
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    const { handle, rect, x, y } = drag.current;
    const all = surface.current!.getBoundingClientRect();
    const by = { x: (e.clientX - x) / all.width, y: (e.clientY - y) / all.height };
    const next = handle
      ? pull(rect, handle, { x: (handle.includes("w") ? rect.x : rect.x + rect.width) + by.x, y: (handle.includes("n") ? rect.y : rect.y + rect.height) + by.y }, ratio, least)
      : { ...rect, x: Math.max(0, Math.min(1 - rect.width, rect.x + by.x)), y: Math.max(0, Math.min(1 - rect.height, rect.y + by.y)) };
    drag.current.last = back(next);
    onCrop(drag.current.last, false);
  }
  const percent = (n: number) => n * 100 + "%";
  return <div ref={surface} className="absolute inset-0 select-none" onDragStart={event => event.preventDefault()}>
    <motion.div role="group" tabIndex={0} aria-label={t("look.crop_area")} data-testid="trim-crop" className="absolute cursor-move touch-none text-white shadow-[0_0_0_9999px_rgb(0_0_0/0.58)] outline-none ring-1 ring-white/90 focus-visible:ring-2 focus-visible:ring-ring"
      initial={false} animate={{ left: percent(rect.x), top: percent(rect.y), width: percent(rect.width), height: percent(rect.height) }} transition={held || reduce ? { duration: 0 } : springFor(0.3)}
      onPointerDown={begin} onPointerMove={move} onLostPointerCapture={() => { if (drag.current) onCrop(drag.current.last, true); drag.current = null; setHeld(false); }}
      onDoubleClick={onDone}
      onKeyDown={e => {
        const step = (e.shiftKey ? 20 : 2);
        const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!by) return;
        e.preventDefault(); e.stopPropagation();
        onCrop(back({ ...rect, x: Math.max(0, Math.min(1 - rect.width, rect.x + by[0] * step * least.width / 64)), y: Math.max(0, Math.min(1 - rect.height, rect.y + by[1] * step * least.height / 64)) }), true);
      }}>
      <div aria-hidden className={"pointer-events-none absolute inset-0 transition-opacity duration-200 " + (held ? "opacity-100" : "opacity-45")}>
        <i className="absolute inset-y-0 left-1/3 border-l border-white/60" /><i className="absolute inset-y-0 left-2/3 border-l border-white/60" />
        <i className="absolute inset-x-0 top-1/3 border-t border-white/60" /><i className="absolute inset-x-0 top-2/3 border-t border-white/60" />
      </div>
      {HANDLES.map(handle => {
        const corner = handle.length === 2, tall = handle === "e" || handle === "w";
        return <div key={handle} data-handle={handle} data-testid={"trim-crop-" + handle} className="absolute size-7 -translate-x-1/2 -translate-y-1/2"
          style={{ left: handle.includes("w") ? 0 : handle.includes("e") ? "100%" : "50%", top: handle.includes("n") ? 0 : handle.includes("s") ? "100%" : "50%", cursor: handle + "-resize" }}>
          <i className={"pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_0_3px_rgb(0_0_0/0.6)] " + (corner ? "size-3" : tall ? "h-5 w-1.5" : "h-1.5 w-5")} />
        </div>;
      })}
    </motion.div>
  </div>;
}
