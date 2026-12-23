import { z } from "zod";
import { RATE, timeline, type Span } from "../audio-editor/timeline";
import { MAX_PACES, paceSchema, savedLength, speedSchema, steadyTempo, stretches, validPaces, type Tempo } from "./pace";

/**
 * What is done to the whole picture and sound after the cuts: crop, turn, mirror, speed, volume. The
 * timeline, the selection and the captions keep the time of the edit; only what is saved is scaled.
 */
const pixels = z.number().int().min(0).max(16384);
export const cropSchema = z.object({ x: pixels, y: pixels, width: pixels, height: pixels }).strict();
export const lookSchema = z.object({
  /** In pixels of the picture as it is shown before turning it; null keeps all of it. */
  crop: cropSchema.nullable(),
  /** Clockwise, after the crop. */
  rotate: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  /** Left and right exchanged, last. */
  flip: z.boolean(),
  /** In percent, like the volume. */
  speed: speedSchema,
  /** Stretches with a speed of their own instead. */
  paces: z.array(paceSchema).max(MAX_PACES).default([]),
  volume: z.number().int().min(0).max(200),
}).strict();
export type Look = z.infer<typeof lookSchema>;
export type Crop = z.infer<typeof cropSchema>;
export const PLAIN: Look = { crop: null, rotate: 0, flip: false, speed: 100, paces: [], volume: 100 };
export const SPEEDS = [50, 75, 100, 125, 150, 200, 300, 400] as const;
/** The most the shorter side of the saved picture may have; null keeps the size. */
export const SIZES = [null, 2160, 1440, 1080, 720, 480] as const;
export type Size = typeof SIZES[number];
export const samePicture = (a: Look, b: Look) => a.rotate === b.rotate && a.flip === b.flip && JSON.stringify(a.crop) === JSON.stringify(b.crop);
export const isPlain = (look: Look) => samePicture(look, PLAIN) && look.speed === 100 && !look.paces.length && look.volume === 100;

/** A picture as it is shown: turned as its file says, `aspect` being the width of one pixel over its height. */
export interface Picture { width: number; height: number; aspect: number }
const SMALLEST = 64;
const sideways = ({ rotate }: Look) => rotate === 90 || rotate === 270;

/** `total`: the length of the source, if its stretches are to be checked. */
export function validLook(look: Look, picture: Picture, total = Infinity) {
  const { crop } = look;
  return validPaces(look.paces, total) && (!crop || (crop.width >= SMALLEST && crop.height >= SMALLEST && [crop.x, crop.y, crop.width, crop.height].every(n => n % 2 === 0)
    && crop.x + crop.width <= picture.width && crop.y + crop.height <= picture.height));
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
/** The size of what is saved, in pixels. */
export function outputSize(look: Look, picture: Picture, size: Size = null) {
  let width = look.crop?.width ?? Math.ceil(picture.width / 2) * 2, height = look.crop?.height ?? Math.ceil(picture.height / 2) * 2;
  if (sideways(look)) [width, height] = [height, width];
  const scale = size === null ? 1 : size / Math.min(width, height);
  return scale < 1 ? { width: even(width * scale), height: even(height * scale) } : { width, height };
}

/** Moving pictures without sound. Their size grows with every second, so they stay short. */
export const GIF_WIDTHS = [320, 480, 640, 800] as const, GIF_RATES = [10, 15, 20] as const, GIF_SECONDS = 60;
export const gifSchema = z.object({ width: z.literal([...GIF_WIDTHS]), fps: z.literal([...GIF_RATES]) }).strict();
export type Gif = z.infer<typeof gifSchema>;
/** A GIF has square pixels, and is never larger than the picture. */
export function gifSize(look: Look, picture: Picture, width: number) {
  const whole = outputSize(look, picture);
  const across = whole.width * (sideways(look) ? 1 / picture.aspect : picture.aspect);
  const scale = Math.min(1, width / across);
  return { width: even(across * scale), height: even(whole.height * scale) };
}

/** A rectangle in parts of a picture, 0 to 1. */
export interface Rect { x: number; y: number; width: number; height: number }
export const WHOLE: Rect = { x: 0, y: 0, width: 1, height: 1 };
export const partOf = (crop: Crop | null, picture: Picture): Rect => crop
  ? { x: crop.x / picture.width, y: crop.y / picture.height, width: crop.width / picture.width, height: crop.height / picture.height } : WHOLE;

const quarter = ({ x, y, width, height }: Rect): Rect => ({ x: 1 - y - height, y: x, width: height, height: width });
const mirror = (rect: Rect): Rect => ({ ...rect, x: 1 - rect.x - rect.width });
/** Where a rectangle of the picture is once it is turned and mirrored, and back. */
export function turned(rect: Rect, { rotate, flip }: Pick<Look, "rotate" | "flip">) {
  for (let i = 0; i < rotate / 90; i++) rect = quarter(rect);
  return flip ? mirror(rect) : rect;
}
export function unturned(rect: Rect, { rotate, flip }: Pick<Look, "rotate" | "flip">) {
  if (flip) rect = mirror(rect);
  for (let i = 0; i < (360 - rotate) % 360 / 90; i++) rect = quarter(rect);
  return rect;
}
/** The shape of the turned picture on the screen, width over height. */
export function shapeOf(picture: Picture, look: Pick<Look, "rotate">) {
  const shape = picture.width * picture.aspect / picture.height;
  return look.rotate === 90 || look.rotate === 270 ? 1 / shape : shape;
}

/** Whole, even pixels, as the encoder needs them. The whole picture is no crop. */
export function cropOf(rect: Rect, picture: Picture): Crop | null {
  const along = (start: number, size: number, all: number) => {
    const limit = Math.floor(all / 2) * 2;
    const length = Math.min(limit, Math.max(SMALLEST, Math.round(size * all / 2) * 2));
    return [Math.max(0, Math.min(limit - length, Math.round(start * all / 2) * 2)), length];
  };
  const [x, width] = along(rect.x, rect.width, picture.width), [y, height] = along(rect.y, rect.height, picture.height);
  return width >= picture.width - 1 && height >= picture.height - 1 ? null : { x, y, width, height };
}

export type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
/**
 * The rectangle after its handle was pulled to a point. `ratio` is its width over its height, both in
 * parts of the picture; the opposite side or corner stays, and nothing leaves the picture.
 */
export function pull(rect: Rect, handle: Handle, to: { x: number; y: number }, ratio: number | null, least: { width: number; height: number }): Rect {
  const across = handle.includes("e") || handle.includes("w"), down = handle.includes("n") || handle.includes("s");
  const west = handle.includes("w"), north = handle.includes("n");
  const right = rect.x + rect.width, bottom = rect.y + rect.height;
  const middle = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  // How far each side can grow from what stays in place.
  const room = {
    width: across ? west ? right : 1 - rect.x : 2 * Math.min(middle.x, 1 - middle.x),
    height: down ? north ? bottom : 1 - rect.y : 2 * Math.min(middle.y, 1 - middle.y),
  };
  let width = across ? west ? right - to.x : to.x - rect.x : rect.width;
  let height = down ? north ? bottom - to.y : to.y - rect.y : rect.height;
  if (ratio) {
    width = across && down ? Math.max(width, height * ratio) : across ? width : height * ratio;
    width = Math.max(width, least.width, least.height * ratio);
    width = Math.min(width, room.width, room.height * ratio);
    height = width / ratio;
  } else {
    width = Math.min(room.width, Math.max(least.width, width));
    height = Math.min(room.height, Math.max(least.height, height));
  }
  return {
    x: across ? west ? right - width : rect.x : middle.x - width / 2,
    y: down ? north ? bottom - height : rect.y : middle.y - height / 2, width, height,
  };
}
/** The largest rectangle of a shape around the middle of another, or as near to it as the picture allows. */
export function shaped(rect: Rect, ratio: number): Rect {
  const width = Math.min(1, ratio), height = width / ratio;
  const place = (start: number, size: number, own: number) => Math.max(0, Math.min(1 - own, start + size / 2 - own / 2));
  return { x: place(rect.x, rect.width, width), y: place(rect.y, rect.height, height), width, height };
}

/** At more than this many frames a second, every other one is left out. */
export const CLOSEST = RATE / 75;
/** When each frame of the saved video is shown, exactly as the filters of the export work it out. */
export function savedFrames(frames: ArrayLike<number>, parts: Span[], speed: number | Tempo) {
  const tempo = typeof speed === "number" ? steadyTempo(speed) : speed;
  const list = stretches(parts, tempo), thin = list.some(stretch => stretch.speed > 100);
  const times: number[] = [];
  let k = 0;
  let i = 0;
  for (const { source, start } of timeline(parts)) {
    if (i && frames[i - 1] >= source.start) i = 0;
    while (i < frames.length && frames[i] < source.start) i++;
    for (; i < frames.length && frames[i] < source.end; i++) {
      const at = start + frames[i] - source.start;
      while (list[k].end <= at) k++;
      const time = list[k].at + Math.trunc((at - list[k].start) * 100 / list[k].speed);
      if (!thin || !times.length || time - times[times.length - 1] >= CLOSEST) times.push(time);
    }
  }
  return { times, total: savedLength(parts, tempo) };
}
