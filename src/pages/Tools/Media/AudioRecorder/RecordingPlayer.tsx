import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useIsPresent } from "motion/react";
import { Flag, Pause, Play, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { showToast } from "@/utils/toast";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";
import { MediaSlider } from "../_shared/controls";

export const LISTEN_SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;
const clock = (seconds: number) => {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = String(Math.floor(whole / 60) % 60).padStart(2, "0") + ":" + String(whole % 60).padStart(2, "0");
  return whole >= 3600 ? Math.floor(whole / 3600) + ":" + minutes : minutes;
};

/** Plays a recording where it is listed, straight from its file. `blocked`: a recording runs, which must not record this. */
export function RecordingPlayer({ url, seconds, marks, blocked, speed, setSpeed, onOutside, failed }: {
  url: string; seconds: number;
  /** In seconds. */
  marks: number[]; blocked: boolean; speed: number; setSpeed: (speed: number) => void;
  /** Opens it in the system's player. */
  onOutside: () => void; failed: string;
}) {
  const { t } = useTranslation("recorder");
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  /** The hand holds the slider; the sound follows once it lets go. */
  const [held, setHeld] = useState<number | null>(null);
  const [length, setLength] = useState(seconds);
  useEffect(() => { if (audio.current) audio.current.playbackRate = speed; }, [speed]);
  // On its way out it is still there for a moment, but another may be heard already.
  const present = useIsPresent();
  useEffect(() => { if (blocked || !present) audio.current?.pause(); }, [blocked, present]);
  // The element tells the time four times a second; the slider follows every frame.
  useEffect(() => {
    if (!playing) return;
    let next: number;
    const follow = () => { setAt(audio.current?.currentTime ?? 0); next = requestAnimationFrame(follow); };
    next = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(next);
  }, [playing]);
  function toggle() {
    const { current } = audio;
    if (!current || blocked) return;
    if (current.paused) void current.play().catch(() => undefined); else current.pause();
  }
  function jump(to: number) {
    setHeld(null);
    setAt(to);
    if (audio.current) audio.current.currentTime = to;
  }
  const shown = held ?? at;
  return <div data-testid={present ? "recording-player" : undefined} inert={!present} className="mt-1.5 ml-[23px] flex flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-lg border bg-muted/30 px-2 py-1.5 text-xs">
    <audio ref={audio} src={url} autoPlay={!blocked} preload="auto"
      onLoadedMetadata={event => { if (Number.isFinite(event.currentTarget.duration)) setLength(event.currentTarget.duration); event.currentTarget.playbackRate = speed; }}
      onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => jump(0)} onError={() => showToast(failed, "error")} />
    <StudioIconButton data-testid={present ? "recording-toggle" : undefined} label={playing ? t("item.pause") : t("item.play")} disabled={blocked} onClick={toggle}>{playing ? <Pause /> : <Play />}</StudioIconButton>
    <span className="w-10 text-right tabular-nums" data-testid="recording-time">{clock(shown)}</span>
    <span className="relative flex min-w-24 flex-1 items-center">
    <MediaSlider data-testid="recording-seek" aria-label={t("item.position")} aria-valuetext={clock(shown)} className="w-full" min={0} max={Math.max(0.1, length)} step={0.1} value={Math.min(shown, length)}
      onChange={event => setHeld(+event.target.value)} onPointerUp={event => jump(+event.currentTarget.value)} onKeyUp={event => { if (held !== null) jump(+event.currentTarget.value); }}
      onBlur={event => { if (held !== null) jump(+event.target.value); }} onPointerCancel={() => setHeld(null)} />
      {marks.map(mark => <i key={mark} aria-hidden className="pointer-events-none absolute -top-0.5 h-1.5 w-0.5 -translate-x-1/2 rounded-full bg-[var(--tool-media)]"
        style={{ left: `calc(${mark / Math.max(0.1, length) * 100}% + ${(0.5 - mark / Math.max(0.1, length)) * 14}px)` }} />)}
    </span>
    <span className="w-10 tabular-nums text-muted-foreground">{clock(length)}</span>
    <Select value={String(speed)} onValueChange={value => setSpeed(+value)}>
      <SelectTrigger size="sm" data-testid="recording-speed" aria-label={t("item.speed")} className="h-7 text-xs"><SelectValue /></SelectTrigger>
      <SelectContent>{LISTEN_SPEEDS.map(value => <SelectItem key={value} value={String(value)}>{value}×</SelectItem>)}</SelectContent>
    </Select>
    <Button type="button" size="sm" variant="ghost" data-testid="recording-outside" onClick={() => { audio.current?.pause(); onOutside(); }}><Volume2 />{t("item.play_outside")}</Button>
    {marks.length > 0 && <div data-testid="recording-marks" className="flex max-h-[68px] w-full flex-wrap gap-1 overflow-y-auto border-t pt-1.5" aria-label={t("item.marks", { count: marks.length })} role="group">
      {marks.map((mark, i) => {
        const current = shown >= mark && shown < (marks[i + 1] ?? Infinity);
        return <button type="button" key={mark} disabled={blocked} aria-current={current || undefined} onClick={() => { jump(mark); void audio.current?.play().catch(() => undefined); }}
          className="flex h-6 items-center gap-1 rounded-md px-1.5 tabular-nums text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 aria-current:text-[var(--tool-media)]">
          <Flag aria-hidden className="size-3" />{clock(mark)}
        </button>;
      })}
    </div>}
  </div>;
}
