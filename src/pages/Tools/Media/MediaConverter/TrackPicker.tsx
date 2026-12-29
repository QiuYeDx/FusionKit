import { useEffect, useRef, useState } from "react";
import { Headphones, LoaderCircle, Square } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { mediaUrl } from "@/media-editing/media-url";
import { matchingTracks, selectedTracks } from "@/media-converter/track-selection";
import type { ExtractAudioSettings, ItemSummary } from "@/media-converter/contract";
import { useMediaConverterPreferences } from "@/store/tools/media/useMediaConverterPreferences";
import { showToast } from "@/utils/toast";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";
import { channelsLabel } from "./labels";
import { languageName } from "./PlanSummaryView";

export function TrackRule({ items, picks }: { items: readonly ItemSummary[]; picks: ReadonlyMap<string, readonly number[]> }) {
  const { t, i18n } = useTranslation("media");
  const { extract, setExtract } = useMediaConverterPreferences();
  const rule = extract.selection?.kind === "match" ? extract.selection : null;
  const tracks = items.flatMap(item => item.media?.kind === "video" ? item.media.audio : []);
  if (!rule && !picks.size && !items.some(item => (item.media?.audio.length ?? 0) > 1)) return null;
  const languages = [...new Set(tracks.map(track => (track.language || "und").toLowerCase()))].sort();
  const channelCounts = [...new Set(tracks.flatMap(track => track.channels ? [track.channels] : []))].sort((a,b) => a-b);
  const waiting = rule ? items.filter(item => !picks.has(item.id) && item.state.status === "idle" && item.media?.kind === "video" && item.media.audio.length &&
    matchingTracks(item.media.audio, rule).length !== 1).length : 0;
  return <div className="space-y-2 text-xs">
    <Button size="sm" variant={rule ? "secondary" : "outline"} className="w-full" data-testid="media-specific"
      aria-pressed={!!rule} onClick={() => setExtract({ allTracks: false, selection: rule ? undefined : { kind: "match" } })}>
      {t(rule ? "tracks.default" : "tracks.specify")}
    </Button>
    {!!picks.size && <p className="text-muted-foreground" data-testid="track-picks-count">{t("manualTracks.count", { amount: picks.size })}</p>}
    {rule && <>
      <div className="flex min-w-0 gap-2">
        <Select value={rule.language || "*"} onValueChange={value => setExtract({ selection: { ...rule, language: value === "*" ? undefined : value } })}>
          <SelectTrigger size="sm" className="min-w-0 flex-1 text-xs" aria-label={t("tracks.language")}><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="*">{t("tracks.language")}</SelectItem>
            {languages.map(lang => <SelectItem value={lang} key={lang}>{languageName(lang, i18n.language) ?? lang}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={String(rule.channels ?? "*")} onValueChange={value => setExtract({ selection: { ...rule, channels: value === "*" ? undefined : +value } })}>
          <SelectTrigger size="sm" className="min-w-0 flex-1 text-xs" aria-label={t("tracks.channels")}><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="*">{t("tracks.channels")}</SelectItem>
            {channelCounts.map(n => <SelectItem key={n} value={String(n)}>{t(channelsLabel(n), { count: n })}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <p className="text-muted-foreground">{t("tracks.waiting", { amount: waiting })}</p>
    </>}
  </div>;
}

let current: (() => void) | undefined;

export function TrackPicker({ item, settings, disabled, start, blocked, selected = [], pick }: {
  selected?: readonly number[]; pick: (id: string, indices: number[]) => void; blocked: boolean; item: ItemSummary; settings: ExtractAudioSettings; disabled: boolean; start: (ids: string[], override: ExtractAudioSettings) => void;
}) {
  const { t, i18n } = useTranslation("media");
  const audio = item.media!.audio;
  const chosen = selectedTracks(audio, settings);
  const manual = !!settings.selection && !chosen.length;
  const matched = matchingTracks(audio, settings.selection);
  const [open, setOpen] = useState(selected.length > 0);
  const [seconds, setSeconds] = useState("0");
  const [heard, setHeard] = useState<{ index: number; busy: boolean } | null>(null);
  const control = useRef<() => void>(undefined);
  useEffect(() => () => control.current?.(), []);
  useEffect(() => { if (blocked || !open) control.current?.(); }, [blocked, open]);
  async function listen(index: number) {
    if (blocked) return;
    current?.();
    if (heard?.index === index) return;
    const abort = new AbortController();
    const audio = new Audio();
    let url: string | undefined;
    const stop = () => {
      abort.abort(); audio.pause(); audio.removeAttribute("src");
      if (url) URL.revokeObjectURL(url);
      if (current === stop) current = undefined;
      if (control.current === stop) { control.current = undefined; setHeard(null); }
    };
    current = control.current = stop;
    setHeard({ index, busy: true });
    try {
      const ms = Math.min(Math.max(0, Math.round((Number(seconds) || 0) * 1000)), Math.floor((item.media?.durationUs ?? 0) / 1000));
      const response = await fetch(mediaUrl("convert", item.id) + "listen/" + index + "/" + ms, { signal: abort.signal });
      if (!response.ok) throw new Error("Preview unavailable");
      const bytes = await response.arrayBuffer();
      if (abort.signal.aborted) return;
      url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
      audio.src = url;
      audio.onended = stop;
      await audio.play();
      if (!abort.signal.aborted) setHeard({ index, busy: false });
    } catch {
      if (!abort.signal.aborted) { stop(); showToast(t("tracks.failed"), "error"); }
    }
  }
  const picks = audio.filter(a => selected.includes(a.index)).map(a => a.index);
  return <div className="ml-[23px] mt-1 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <Button size="xs" variant="outline" data-testid="track-picker" aria-expanded={open} onClick={() => setOpen(!open)}>{t("tracks.specify")}</Button>
      {picks.length > 0 && <Button size="xs" data-testid="track-start" disabled={disabled} onClick={() => {
        control.current?.(); start([item.id], { ...settings, allTracks: false, selection: { kind: "indices", indices: picks } });
      }}>{t("tracks.start", { amount: picks.length })}</Button>}
      {picks.length > 0 && <>
        <Button size="xs" variant="ghost" data-testid="track-reset" onClick={() => pick(item.id, [])}>{t("manualTracks.reset")}</Button>
        <span className="text-muted-foreground">{t("tracks.separate")}</span>
      </>}
      {manual && <span className="text-amber-700 dark:text-amber-400">{t(!settings.selection?.kind || settings.selection.kind === "match" && !settings.selection.channels && !settings.selection.language
        ? "tracks.choose" : matched.length ? "tracks.ambiguous" : "tracks.none")}</span>}
    </div>
    {open && <div className="my-1 rounded-md border p-2">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <label className="flex items-center gap-1">{t("tracks.from")}<Input type="number" min={0} className="h-7 w-20 text-xs" value={seconds}
          onChange={e => setSeconds(e.target.value)} />s</label>

      </div>
      <div className="max-h-52 overflow-y-auto">{audio.map(track => {
        const name = [t("plan.output_track", { number: track.typeIndex + 1 }), languageName(track.language, i18n.language),
          track.title, track.channels && t(channelsLabel(track.channels), { count: track.channels }), track.codec.toUpperCase()].filter(Boolean).join(" · ");
        return <div key={track.index} className="flex min-w-0 items-center gap-2 py-1" data-testid="track-choice">
          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2"><Checkbox checked={selected.includes(track.index)}
            onCheckedChange={on => pick(item.id, on ? [...selected, track.index] : selected.filter(index => index !== track.index))} />
            <span className="truncate" title={name}>{name}</span></label>
          <StudioIconButton disabled={blocked} data-testid="track-preview" label={t(blocked ? "tracks.blocked" : "tracks.preview") + " · " + name}
            onClick={() => void listen(track.index)}>{heard?.index === track.index ? heard.busy ? <LoaderCircle className="animate-spin" /> : <Square /> : <Headphones />}</StudioIconButton>
        </div>;
      })}</div>
    </div>}
  </div>;
}
