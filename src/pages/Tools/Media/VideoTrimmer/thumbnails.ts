import { RATE } from "@/audio-editor/timeline";
import type { VideoProject } from "@/media-editing/contract";
import { outputSize, partOf, WHOLE, type Look } from "@/media-editing/look";
import { lowerBound } from "@/media-editing/timeline";

/** Twice what the timeline is high, for sharp screens. */
const HEIGHT = 200;
/** About 60 MB of pictures. */
const KEPT = 260;
export interface Thumbnail { picture: HTMLCanvasElement; born: number }

/**
 * Small pictures of the source by frame, read once and kept: a zoom, a cut or a crop shows what is there
 * already. They are taken one after the other from a video element of their own, and wait while the hand
 * or the player needs the disk.
 */
export class Thumbnails {
  private raw = new Map<number, HTMLCanvasElement>();
  private seen = new Map<number, Thumbnail>();
  private frames: number[] = [];
  private queue: number[] = [];
  private pointed: number | null = null;
  private video: HTMLVideoElement | null = null;
  private running = false;
  private closed = false;
  private look: Look | null = null;
  constructor(private project: VideoProject, private direct: boolean, private busy: () => boolean, private changed: () => void) {}

  /** The picture of a frame as the edit shows it, or the nearest one there is within `reach`. */
  get(frame: number, reach: number, look: Look): Thumbnail | undefined {
    if (look !== this.look) { this.look = look; this.seen.clear(); }
    if (!this.raw.has(frame)) {
      const i = lowerBound(this.frames, frame);
      const near = [this.frames[i - 1], this.frames[i]].filter(at => at !== undefined && Math.abs(at - frame) <= reach);
      if (!near.length) return undefined;
      frame = near.length > 1 && frame - near[0] > near[1] - frame ? near[1] : near[0];
    }
    const known = this.seen.get(frame);
    if (known) return known;
    const made = { picture: this.shape(this.raw.get(frame)!, look), born: performance.now() };
    this.seen.set(frame, made);
    return made;
  }
  has(frame: number) { return this.raw.has(frame); }

  /** What the timeline shows now. What was asked for before and is not in it is dropped. */
  want(frames: number[]) {
    this.queue = frames.filter(frame => !this.raw.has(frame));
    // Kept in use, so that the oldest unseen ones go first.
    for (const frame of frames) { const picture = this.raw.get(frame); if (picture) { this.raw.delete(frame); this.raw.set(frame, picture); } }
    if (!this.running) { this.running = true; void this.work().finally(() => { this.running = false; }); }
  }
  /** One the hand points at, before all others. */
  peek(frame: number) {
    if (this.raw.has(frame)) return;
    this.pointed = frame;
    if (!this.running) { this.running = true; void this.work().finally(() => { this.running = false; }); }
  }
  private async work() {
    while ((this.queue.length || this.pointed !== null) && !this.closed) {
      if (this.busy()) { await new Promise(resolve => setTimeout(resolve, 80)); continue; }
      const frame = this.pointed ?? this.queue.shift()!;
      this.pointed = null;
      if (this.raw.has(frame)) continue;
      const picture = await (this.direct ? this.grab(frame) : this.fetch(frame)).catch(() => null);
      if (this.closed) return;
      if (!picture) continue;
      this.raw.set(frame, picture);
      this.frames.splice(lowerBound(this.frames, frame), 0, frame);
      if (this.raw.size > KEPT) {
        const [oldest] = this.raw.keys();
        this.raw.delete(oldest);
        this.seen.delete(oldest);
        this.frames.splice(lowerBound(this.frames, oldest), 1);
      }
      this.changed();
    }
  }
  private canvas(source: CanvasImageSource, width: number, height: number) {
    const canvas = document.createElement("canvas");
    canvas.height = HEIGHT;
    // Square pixels from here on.
    canvas.width = Math.max(1, Math.round(HEIGHT * width * this.project.aspect / height));
    canvas.getContext("2d")!.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas;
  }
  private async grab(frame: number) {
    const { media, offset, frames } = this.project;
    if (!this.video) {
      this.video = document.createElement("video");
      this.video.crossOrigin = "anonymous";
      this.video.preload = "auto";
      this.video.muted = true;
      this.video.src = media + "source";
    }
    const { video } = this;
    const next = frames[lowerBound(frames, frame) + 1] ?? frame;
    await new Promise<void>((resolve, reject) => {
      const done = (error?: Error) => {
        clearTimeout(timer);
        video.removeEventListener("seeked", look);
        video.removeEventListener("loadeddata", look);
        video.removeEventListener("error", fail);
        if (error) reject(error); else resolve();
      };
      const look = () => { if (!video.seeking && video.readyState >= 2) done(); };
      const fail = () => done(new Error("No picture"));
      const timer = setTimeout(fail, 8000);
      video.addEventListener("seeked", look);
      video.addEventListener("loadeddata", look);
      video.addEventListener("error", fail);
      video.currentTime = (frame + offset) / RATE + Math.min(0.008, (next - frame) / RATE / 3);
    });
    return this.canvas(video, this.project.width, this.project.height);
  }
  private async fetch(frame: number) {
    const image = new Image();
    image.src = await window.videoTrimmer!.frame({ id: this.project.id, at: frame, small: true });
    await image.decode();
    return this.canvas(image, this.project.width, this.project.height);
  }
  /** Crops, turns and mirrors a picture like the edit does. */
  private shape(raw: HTMLCanvasElement, look: Look) {
    const { crop, rotate, flip } = look;
    if (!crop && !rotate && !flip) return raw;
    const part = crop ? partOf(crop, this.project) : WHOLE;
    const size = outputSize(look, this.project);
    const wide = size.width * (rotate % 180 ? 1 / this.project.aspect : this.project.aspect);
    const canvas = document.createElement("canvas");
    canvas.height = HEIGHT;
    canvas.width = Math.max(1, Math.round(HEIGHT * wide / size.height));
    const context = canvas.getContext("2d")!;
    context.translate(canvas.width / 2, canvas.height / 2);
    if (flip) context.scale(-1, 1);
    context.rotate(rotate * Math.PI / 180);
    const [width, height] = rotate % 180 ? [canvas.height, canvas.width] : [canvas.width, canvas.height];
    context.drawImage(raw, part.x * raw.width, part.y * raw.height, part.width * raw.width, part.height * raw.height, -width / 2, -height / 2, width, height);
    return canvas;
  }
  close() {
    this.closed = true;
    this.queue = [];
    if (this.video) { this.video.removeAttribute("src"); this.video.load(); }
  }
}
