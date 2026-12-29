import { RATE, slice, type Span } from "@/audio-editor/timeline";
import { curveAt } from "@/audio-editor/loudness";
import type { VideoProject } from "@/media-editing/contract";
import { speedAt, steadyTempo, type Tempo } from "@/media-editing/pace";
import { segmentAt } from "@/media-editing/segments";
import { lowerBound } from "@/media-editing/timeline";

/** Chromium's list of sound tracks, which TypeScript does not know. The id is the number of the stream, from one. */
interface Track { id: string; enabled: boolean }
type Video = HTMLVideoElement & { audioTracks?: ArrayLike<Track> };

/** Where a frame of the source is found: in which file, when, and from which source time on. */
interface Place { url: string; time: number; origin: number }
/** A stretch played without a jump: from `start` to `end` in the source, beginning at `at` on the timeline. */
interface Run extends Span { at: number; url: string; origin: number }

interface Deck {
  video: Video; gain: GainNode | null;
  /** The treated sound of the same moment, which plays along when there is any, and how loud each of the two is. */
  sound: HTMLAudioElement; mix: { own: GainNode; treated: GainNode } | null;
  url: string; ready: boolean;
  /** Counts the jumps, so that one overtaken by the next is not taken for it. */
  turn: number;
  run: Run | null;
}

/** `source`: the file itself. `pieces`: ffmpeg's version of it, for what the browser cannot decode. */
export type PlayerMode = "opening" | "source" | "pieces" | "stills";
export interface PlayerEvents {
  mode(mode: PlayerMode): void;
  /** The timeline position while playing, null when it ends or is stopped. */
  position(at: number | null): void;
  waiting(on: boolean): void;
  /** The source frame the front picture shows. */
  shown(frame: number): void;
  failed(): void;
}

/** Seconds a deck runs unseen before its cut, so that it is up to speed when it is needed. */
const LEAD = 0.12;
const FADE = 0.006;
/** Seconds before a cut to change places: a picture is sent off 13 ms ahead of the clock, and a refresh of the screen, 17 ms, may be missed. */
const EARLY = 0.045;
const SPARE = 0.012;
const SLOW = 90;

/** A little into the frame: a time on its edge could round to the one before. */
function inside(frames: ArrayLike<number>, frame: number) {
  const next = frames[lowerBound(frames, frame) + 1] ?? frame;
  return Math.min(0.008, Math.max(0, next - frame) / RATE / 3);
}

/**
 * Plays an edit straight from the source. Three video elements lie on top of each other: one is seen, the
 * others wait at the start of what comes after the next cuts. At a cut they change places, so a jump
 * costs nothing, and nothing has to be rendered before it can be watched.
 */
export class Player {
  mode: PlayerMode = "opening";
  private decks: Deck[] = [];
  private audio: { context: AudioContext; level: GainNode; master: GainNode; limit: AudioNode } | null = null;
  private runs: Run[] = [];
  private index = 0;
  private playing = false;
  private stalled = false;
  private gap: Span | null = null;
  private frame = 0;
  /** How long a deck takes from being told to play until it does. */
  private delay = 0.05;
  private tempo: Tempo = steadyTempo(100);
  private volume = 1;
  private track: number | null;
  /** What to hear instead of the sound in the file, below the address of its track. */
  private treatment: string | null = null;
  /** The browser has no decoder for the track, so it is always heard through ffmpeg. */
  private mute = false;
  /** The volume leveling gives each step of the timeline. */
  private curve: Float32Array | null = null;
  private original = false;
  /** The volume of the fades at a moment of the timeline. */
  private faded: ((at: number) => number) | null = null;
  private fixed = 0;
  /** What to show while nothing plays, and whether the front deck is on its way there. */
  private want = 0;
  private seeking = false;
  private cost = 0;
  private asked = 0;
  private tuning: ReturnType<typeof setTimeout> | undefined;
  private cut: ReturnType<typeof setTimeout> | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(private project: VideoProject, private box: HTMLElement, private on: PlayerEvents, track: number | null) {
    this.track = track;
    for (let i = 0; i < 3; i++) {
      const video = document.createElement("video") as Video;
      video.crossOrigin = "anonymous";
      video.preload = "auto";
      video.playsInline = true;
      video.disablePictureInPicture = true;
      video.className = "absolute inset-0 size-full object-fill";
      // Animation frames stop in a hidden window; the video's own events go on.
      video.addEventListener("timeupdate", () => this.tick(false));
      const sound = new Audio();
      sound.crossOrigin = "anonymous";
      sound.preload = "auto";
      this.decks.push({ video, sound, mix: null, gain: null, url: "", ready: false, turn: 0, run: null });
      box.append(video, sound);
    }
    this.stack();
  }

  private get front() { return this.decks[0]; }
  /** Seconds since the hand or the player last asked for something. */
  get busy() { return this.playing || this.seeking || performance.now() - this.asked < 160; }

  /** Tries the file itself, then what ffmpeg makes of it. */
  async open(at: number) {
    this.want = at;
    const direct = await this.check().catch(() => false);
    if (this.closed) return;
    this.mode = direct ? "source" : this.project.exact ? "pieces" : "stills";
    this.on.mode(this.mode);
    this.refresh();
  }
  private async check() {
    const { frames, offset } = this.project;
    const { video } = this.front;
    // Away from the start, where an edit list or a wrong offset would show.
    const probe = frames[Math.floor((frames.length - 1) / 2)];
    const place = { url: this.project.media + "source", time: (probe + offset) / RATE, origin: 0 };
    let watching = true;
    const drawn = new Promise<boolean>(resolve => {
      const look = () => video.requestVideoFrameCallback((_, { mediaTime }) => {
        if (Math.abs(mediaTime - place.time) < 0.004) resolve(true); else if (watching) look();
      });
      look();
    });
    try {
      if (!await this.seek(this.front, place, inside(frames, probe), 6000)) return false;
      if (!video.videoWidth) return false;
      this.mute = this.track !== null && !this.pick(video);
      // Nothing is drawn in a hidden window, and then there is nothing to compare.
      return await Promise.race([drawn, new Promise<boolean>(resolve => { setTimeout(() => resolve(document.hidden), 1000); })]);
    } finally { watching = false; }
  }
  /** Lets the chosen sound through; false if the browser cannot decode it. */
  private pick(video: Video) {
    const tracks = Array.from(video.audioTracks ?? []);
    const wanted = tracks.find(track => track.id === String((this.track ?? -1) + 1));
    for (const track of tracks) if (track.enabled !== (track === wanted)) track.enabled = track === wanted;
    return !!wanted;
  }

  private place(frame: number, mode = this.mode): Place {
    const { media, offset, frames } = this.project;
    if (mode === "source") return { url: media + "source", time: (frame + offset) / RATE, origin: -offset };
    const piece = segmentAt(frames, frame);
    return { url: `${media}piece/${this.track ?? "none"}/${piece.index}`, time: (frame - piece.start) / RATE, origin: piece.start };
  }

  /** Where the treated sound of the track is, if it is heard at all. */
  private get listen() {
    if (this.track === null || this.mode === "opening") return null;
    return this.treatment || (this.mute && this.mode === "source") ? `${this.project.media}sound/${this.track}/${this.treatment ?? "plain"}` : null;
  }
  /** Brings the treated sound to the moment of the picture. */
  private async tune(deck: Deck, frame: number, timeout = 60000) {
    const { listen } = this, { sound } = deck;
    if (!listen) { if (sound.src) sound.removeAttribute("src"); return; }
    if (sound.getAttribute("src") !== listen) sound.src = listen;
    const time = Math.max(0, frame / RATE);
    if (Math.abs(sound.currentTime - time) > 0.001 || sound.readyState < 3) sound.currentTime = time;
    await new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer);
        for (const name of ["seeked", "canplay", "error"]) sound.removeEventListener(name, look);
        resolve();
      };
      const look = () => { if (sound.error || (!sound.seeking && sound.readyState >= 3)) done(); };
      const timer = setTimeout(done, timeout);
      for (const name of ["seeked", "canplay", "error"]) sound.addEventListener(name, look);
      look();
    });
  }

  /** True once the picture at that time is there; false if it failed or another jump came first. `heard`: its sound too. */
  private async seek(deck: Deck, place: Place, nudge: number, timeout = 60000, heard = false): Promise<boolean> {
    const picture = this.look(deck, place, nudge, timeout);
    const { turn } = deck;
    if (!await picture) return false;
    if (heard) await this.tune(deck, (place.time + nudge) * RATE + place.origin);
    if (turn !== deck.turn) return false;
    deck.ready = true;
    return true;
  }
  private look(deck: Deck, place: Place, nudge: number, timeout: number): Promise<boolean> {
    const { video } = deck;
    const turn = ++deck.turn;
    deck.ready = false;
    if (deck.url !== place.url) {
      deck.url = place.url;
      video.src = place.url;
    }
    video.currentTime = place.time + nudge;
    return new Promise(resolve => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        for (const name of ["seeked", "loadeddata", "canplay"]) video.removeEventListener(name, look);
        video.removeEventListener("error", fail);
        resolve(ok && turn === deck.turn);
      };
      const look = () => {
        if (turn !== deck.turn) done(false);
        else if (!video.seeking && video.readyState >= 2) done(true);
      };
      const fail = () => done(false);
      const timer = setTimeout(fail, timeout);
      for (const name of ["seeked", "loadeddata", "canplay"]) video.addEventListener(name, look);
      video.addEventListener("error", fail);
      look();
    });
  }

  /** Shows a frame of the source as soon as it can. While one is on its way only the newest wish is kept. */
  show(frame: number) {
    this.want = frame;
    this.asked = performance.now();
    if (!this.playing) this.refresh();
  }
  private refresh() {
    if (this.closed || this.playing || this.seeking || this.mode === "opening" || this.mode === "stills") return;
    const { frames, keys } = this.project;
    let frame = this.want;
    const { video, url } = this.front;
    // Far from a whole frame a jump can take long. While the hand moves on, the whole one before it comes first.
    if (this.mode === "source" && this.cost > SLOW && performance.now() - this.asked < 60) {
      const i = lowerBound(keys, frame + 1) - 1;
      const key = keys[i];
      const now = Math.round(video.currentTime * RATE) - this.project.offset;
      if (key !== undefined && !(now >= key && now < (keys[i + 1] ?? Infinity))) frame = key;
    }
    const place = this.place(frame);
    const nudge = inside(frames, frame);
    if (url === place.url && this.front.ready && Math.abs(video.currentTime - place.time - nudge) < 0.0005) { this.on.shown(frame); return; }
    this.seeking = true;
    const began = performance.now();
    const same = url === place.url;
    void this.seek(this.front, place, nudge).then(ok => {
      this.seeking = false;
      if (this.closed || this.playing) return;
      if (same && frame !== keys[lowerBound(keys, frame)]) this.cost = this.cost * 0.6 + (performance.now() - began) * 0.4;
      if (this.front.video.error) { this.broken(); return; }
      if (this.mode === "source" && this.track !== null) this.pick(video);
      if (ok) this.on.shown(frame);
      clearTimeout(this.tuning);
      // Its sound can wait until the hand rests.
      if (ok && this.listen) this.tuning = setTimeout(() => { if (!this.playing && !this.closed) void this.tune(this.front, this.want); }, 180);
      if (this.want !== frame) this.refresh();
    });
  }
  /** What the file promised at its start does not hold everywhere, so let ffmpeg read it. */
  private broken() {
    if (this.mode === "source" && this.project.exact) {
      this.mode = "pieces";
      for (const deck of this.decks) { deck.url = ""; deck.ready = false; }
      this.on.mode(this.mode);
      this.refresh();
    } else this.on.failed();
  }

  setTrack(track: number | null) {
    if (track === this.track) return;
    this.track = track;
    if (this.mode === "opening") return;
    this.stop();
    // Another track may be the one the browser can, or cannot, decode.
    this.mode = "opening";
    for (const deck of this.decks) { deck.url = ""; deck.ready = false; }
    this.on.mode(this.mode);
    void this.open(this.want);
  }
  /** Noise reduction, as main names it; null for the sound of the file. */
  setTreatment(treatment: string | null) {
    if (treatment === this.treatment) return;
    const at = this.playing ? this.position() : this.want;
    this.stop();
    this.treatment = treatment;
    // Made ready while the hand is still on the switch.
    if (treatment) void this.tune(this.front, at);
    this.blend();
  }
  /** Follows at once, also while it plays. */
  setCurve(curve: Float32Array | null) { this.curve = curve; this.route(); }
  setFades(faded: ((at: number) => number) | null) { this.faded = faded; this.route(); }
  setOriginal(original: boolean) { this.original = original; this.blend(); this.route(); }
  /** Also while it plays. */
  setTempo(tempo: Tempo) { this.tempo = tempo; }
  private rateAt(frame: number) { return speedAt(this.tempo, frame) / 100; }
  private pace({ video, sound }: Deck, rate: number) { if (video.playbackRate !== rate) video.playbackRate = sound.playbackRate = rate; }
  /** 1 is the volume of the file. */
  setVolume(volume: number) {
    this.volume = volume;
    this.audio?.master.gain.setTargetAtTime(volume, this.audio.context.currentTime, 0.015);
    this.route();
  }
  private limited: boolean | null = null;
  private route() {
    if (!this.audio) return;
    const { level, master, limit, context } = this.audio;
    if (!this.faded && (!this.curve || this.original)) level.gain.setTargetAtTime(1, context.currentTime, 0.015);
    // Up to the volume of the file nothing can be too loud, and the sound stays untouched.
    const limited = this.volume > 1 || (!!this.curve && !this.original);
    if (limited === this.limited) return;
    this.limited = limited;
    master.disconnect();
    master.connect(limited ? limit : context.destination);
  }
  /** Which of the two sounds is heard. Both keep playing, so that comparing them has no gap. */
  private blend() {
    if (!this.audio) return;
    const now = this.audio.context.currentTime;
    const treated = !!this.listen && (this.mute || !this.original);
    for (const { mix } of this.decks) {
      mix!.own.gain.setTargetAtTime(treated ? 0 : 1, now, 0.012);
      mix!.treated.gain.setTargetAtTime(treated ? 1 : 0, now, 0.012);
    }
  }

  /** The sound goes through one mixer: it fades over a cut, and can be louder than the file. */
  private sound() {
    clearTimeout(this.idle);
    if (!this.audio) {
      const context = new AudioContext({ latencyHint: "interactive" });
      const level = context.createGain(), master = context.createGain();
      master.gain.value = this.volume;
      level.connect(master);
      const limit = context.createDynamicsCompressor();
      limit.threshold.value = -1;
      limit.knee.value = 0;
      limit.ratio.value = 20;
      limit.attack.value = 0.001;
      limit.release.value = 0.08;
      limit.connect(context.destination);
      for (const deck of this.decks) {
        deck.gain = context.createGain();
        deck.gain.gain.value = 0;
        deck.gain.connect(level);
        deck.mix = { own: context.createGain(), treated: context.createGain() };
        deck.mix.treated.gain.value = 0;
        context.createMediaElementSource(deck.video).connect(deck.mix.own).connect(deck.gain);
        context.createMediaElementSource(deck.sound).connect(deck.mix.treated).connect(deck.gain);
      }
      this.audio = { context, level, master, limit };
      this.route();
      this.blend();
    }
    if (this.audio.context.state !== "running") void this.audio.context.resume();
  }
  private fade(deck: Deck, to: number) {
    if (!this.audio || !deck.gain) return;
    const { gain } = deck.gain, now = this.audio.context.currentTime;
    gain.cancelScheduledValues(now);
    gain.setTargetAtTime(this.track === null ? 0 : to, now, FADE);
  }

  /** Plays `from` to `to` of the edit. `gap`: what a proposed cut takes out, for the position to jump over. */
  private ended?: () => void;
  play(parts: Span[], from: number, to: number, gap: Span | null = null, ended?: () => void) {
    if (this.closed || this.mode === "opening" || this.mode === "stills") return;
    this.halt();
    this.runs = this.plan(parts, from, to);
    if (!this.runs.length) return;
    this.ended = ended;
    this.gap = gap;
    this.index = 0;
    this.playing = true;
    this.sound();
    this.stack();
    const [first] = this.runs, { front } = this;
    const time = (first.start - first.origin) / RATE;
    // Usually the picture is there already, because the playhead stands on it.
    const tuned = !this.listen || (front.sound.getAttribute("src") === this.listen && front.sound.readyState >= 3 && !front.sound.seeking && Math.abs(front.sound.currentTime - first.start / RATE) < 0.02);
    const there = tuned && front.ready && front.url === first.url && Math.abs(front.video.currentTime - time) < 0.02;
    front.run = first;
    this.on.position(first.at);
    if (there) this.start(front); else {
      this.wait(true);
      this.load(front, first, 0);
    }
    this.follow();
    this.prepare();
  }
  private plan(parts: Span[], from: number, to: number) {
    const { frames } = this.project;
    const runs: Run[] = [];
    let at = from;
    for (const part of slice(parts, from, to)) {
      for (let start = part.start; start < part.end;) {
        const end = this.mode === "pieces" ? Math.min(part.end, segmentAt(frames, start).end) : part.end;
        const place = this.place(start);
        const last = runs.at(-1);
        // A split changes nothing for the ear or eye.
        if (last && last.end === start && last.url === place.url) last.end = end;
        else runs.push({ start, end, at, url: place.url, origin: place.origin });
        at += end - start;
        start = end;
      }
    }
    return runs;
  }
  private load(deck: Deck, run: Run, lead: number) {
    deck.run = run;
    const time = (run.start - run.origin) / RATE;
    void this.seek(deck, { url: run.url, time: Math.max(0, time - lead), origin: run.origin }, lead ? 0 : inside(this.project.frames, run.start), 60000, true).then(ok => {
      if (this.closed || !this.playing || deck.run !== run) return;
      if (!ok && deck.video.error) {
        const at = this.position();
        this.stop();
        if (this.mode === "source") this.broken(); else this.on.failed();
        this.show(at);
        return;
      }
      if (ok && this.mode === "source" && this.track !== null) this.pick(deck.video);
      this.tick(false);
    });
  }
  /** Sends the hidden decks to the starts of the next runs. The one after next matters only if the next is short. */
  private prepare() {
    const next = this.runs[this.index + 1], after = this.runs[this.index + 2];
    const wanted = [next, after && next.end - next.start < 1.5 * RATE * this.rateAt(next.start) ? after : undefined];
    const free = this.decks.slice(1).filter(deck => !deck.run || !wanted.includes(deck.run));
    for (const run of wanted) {
      if (!run || this.decks.some(deck => deck.run === run)) continue;
      const deck = free.pop();
      if (deck) { this.rest(deck); this.load(deck, run, LEAD * this.rateAt(run.start)); }
    }
  }
  private start(deck: Deck) {
    this.wait(false);
    this.fade(deck, 1);
    this.run(deck);
  }
  private run(deck: Deck) {
    // A new source starts at its default speed again.
    const rate = this.rateAt(Math.max(deck.run?.start ?? 0, this.at(deck)));
    deck.video.playbackRate = deck.sound.playbackRate = rate;
    void deck.video.play().catch(() => undefined);
    if (this.listen) void deck.sound.play().catch(() => undefined);
  }
  private rest({ video, sound }: Deck) {
    if (!video.paused) video.pause();
    if (!sound.paused) sound.pause();
  }
  /** Two players drift apart by a little; more than a moment would show on the lips. */
  private align(deck: Deck) {
    const { sound } = deck;
    if (!this.listen || sound.paused || sound.seeking || deck.video.paused || performance.now() - this.fixed < 700) return;
    const off = sound.currentTime - this.at(deck) / RATE;
    if (Math.abs(off) < 0.045) return;
    this.fixed = performance.now();
    sound.currentTime -= off;
  }
  private wait(on: boolean) {
    if (this.stalled === on) return;
    this.stalled = on;
    this.on.waiting(on);
  }
  private follow() {
    cancelAnimationFrame(this.frame);
    const step = () => {
      if (!this.playing) return;
      this.frame = requestAnimationFrame(step);
      this.tick(true);
    };
    this.frame = requestAnimationFrame(step);
  }
  private at(deck: Deck) { return deck.run ? deck.video.currentTime * RATE + deck.run.origin : 0; }
  /** The source frame being played. */
  private position() { return this.front.run ? Math.max(this.front.run.start, Math.min(this.front.run.end - 1, Math.round(this.at(this.front)))) : this.want; }

  private tick(report: boolean) {
    if (!this.playing || this.closed) return;
    const { front } = this, run = front.run!;
    if (this.stalled && front.ready && front.video.paused && this.at(front) < run.end) this.start(front);
    const rate = this.rateAt(Math.max(run.start, this.at(front)));
    this.pace(front, rate);
    const left = (run.end - this.at(front)) / RATE / rate;
    const next = this.runs[this.index + 1];
    const deck = next && this.decks.find(deck => deck.run === next);
    if (deck?.ready && deck.video.paused && !front.video.paused) {
      const ahead = (next.start - this.at(deck)) / RATE / this.rateAt(next.start);
      // Rather a moment too soon: that skips a few milliseconds, but a late one would leave a hole.
      if (left <= ahead + this.delay + EARLY + SPARE) {
        this.fade(deck, 0);
        this.run(deck);
      }
    }
    // Animation frames are too coarse for this, and now and then one is left out.
    if (left > EARLY && left < EARLY + 0.05 && !front.video.paused) {
      clearTimeout(this.cut);
      this.cut = setTimeout(() => this.tick(false), (left - EARLY) * 1000);
    }
    if (left <= EARLY || front.video.ended) {
      if (!next) { const ended = this.ended; this.stop(); ended?.(); return; }
      // Nothing that was cut out may be seen or heard, so the front waits here for the other to arrive.
      const arrived = !front.video.paused;
      const late = deck?.ready ? (next.start - this.at(deck)) / RATE : Infinity;
      if (arrived) {
        // Stopping takes a frame or two, so the one behind is stopped only when it is out of sight.
        if (late > 0) this.rest(front);
        this.fade(front, 0);
        if (deck?.ready && !deck.video.paused) this.delay = Math.max(0, Math.min(0.25, this.delay + (late / this.rateAt(next.start) + SPARE / 2) * 0.4));
      }
      if (deck?.ready) {
        if (deck.video.paused) this.run(deck);
        if (late <= 0) {
          this.index++;
          this.decks = [deck, ...this.decks.filter(other => other !== deck)];
          front.run = null;
          this.stack();
          this.start(deck);
          this.rest(front);
          this.prepare();
        }
      } else this.wait(true);
    }
    if (report && !this.stalled) {
      const { run } = this.front;
      if (!run) return;
      this.align(this.front);
      const own = Math.max(run.at, Math.min(run.at + run.end - run.start, run.at + Math.round(this.at(this.front)) - run.start));
      const at = this.gap && own >= this.gap.start ? own + this.gap.end - this.gap.start : own;
      const curve = this.original ? null : this.curve;
      if ((curve || this.faded) && this.audio) this.audio.level.gain.setTargetAtTime((curve ? curveAt(curve, at) : 1) * (this.faded?.(at) ?? 1), this.audio.context.currentTime, 0.02);
      this.on.position(at);
    }
  }
  /** The first deck lies on top. */
  private stack() {
    this.decks.forEach(({ video }, i) => {
      video.style.zIndex = String(2 - i);
      if (i === 0 && this.playing) video.dataset.testid = "trim-video"; else delete video.dataset.testid;
    });
  }

  private halt() {
    this.ended = undefined;
    cancelAnimationFrame(this.frame);
    clearTimeout(this.cut);
    clearTimeout(this.tuning);
    this.playing = false;
    for (const deck of this.decks) {
      this.rest(deck);
      this.fade(deck, 0);
      deck.run = null;
    }
    this.wait(false);
  }
  stop() {
    if (!this.playing) return;
    this.halt();
    this.stack();
    this.seeking = false;
    this.on.position(null);
    // Back to where the playhead stands, unless the page moves it there with this very stop.
    setTimeout(() => this.refresh(), 30);
    // The sound card may rest, but not between two quick presses of the space bar.
    clearTimeout(this.idle);
    this.idle = setTimeout(() => { if (!this.playing) void this.audio?.context.suspend(); }, 8000);
  }
  close() {
    this.halt();
    this.closed = true;
    clearTimeout(this.idle);
    for (const { video, sound } of this.decks) {
      sound.removeAttribute("src");
      sound.load();
      video.removeAttribute("src");
      video.load();
      video.remove();
    }
    void this.audio?.context.close();
  }
}
