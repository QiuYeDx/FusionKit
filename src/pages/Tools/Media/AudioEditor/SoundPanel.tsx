import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AudioWaveform } from "lucide-react";
import { TARGETS } from "@/audio-editor/loudness";
import { formatTime, slice, treated, validSample, type Edit } from "@/audio-editor/timeline";
import { cueSelection } from "@/media-editing/timeline";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ToolPanel } from "../../_shared/ui/ToolPanel";
import { ToolRadioButtonGroup } from "../../_shared/ui/ToolRadioButtonGroup";
import { JobBar, MediaSlider } from "../_shared/controls";
import type { Sound } from "./useSound";

const START = { target: -16, even: 60 };
const TARGET_LABELS = { [-14]: "sound.target_video", [-16]: "sound.target_podcast", [-19]: "sound.target_mono", [-23]: "sound.target_tv" } as const;
const lufs = (value: number) => Number.isFinite(value) ? value.toFixed(1).replace("-", "−") : "—";

function Treatment({ id, title, hint, on, disabled, onChange, state, children }: {
  id: string; title: string; hint: string; on: boolean; disabled: boolean; onChange: (on: boolean) => void; state: string; children: ReactNode;
}) {
  return <div className="px-3 py-2.5 text-xs not-first:border-t">
    <label className="flex cursor-pointer items-center gap-2.5">
      <Switch size="sm" data-testid={"sound-" + id} checked={on} disabled={disabled} onCheckedChange={onChange} />
      <span className="font-medium">{title}</span><span className="min-w-0 text-muted-foreground">{hint}</span>
    </label>
    <DialogTransition transitionKey={state} stageClassName="pt-2.5 pl-9">{children}</DialogTransition>
  </div>;
}

/** Noise reduction and even volume, and the switch between the result and the original. */
export function SoundPanel({ sound, edit, frames, commit, change, stop, disabled, original, setOriginal }: {
  sound: Sound; edit: Edit; frames: number; commit: (edit: Edit) => void; change: (edit: Edit) => void; stop: () => void; disabled: boolean;
  original: boolean; setOriginal: (original: boolean) => void;
}) {
  const { t } = useTranslation("recorder");
  const { denoise, leveling } = edit;
  const [even, setEven] = useState<number | null>(null);
  // The selection as one stretch of the source; across a cut it would hold the cut's click.
  const pieces = slice(edit.parts, edit.selection.start, edit.selection.end);
  const picked = pieces.length === 1 && validSample(pieces[0], frames) ? pieces[0] : null;
  const learn = <Button size="sm" variant="outline" data-testid="sound-learn" disabled={disabled || !picked} title={t("sound.learn_hint")} onClick={() => { if (picked) sound.learn(picked); }}>{t("sound.learn")}</Button>;
  const progress = <div className="max-w-80 space-y-1.5 pb-0.5 text-muted-foreground"><p role="status">{t("sound.measuring")} <span className="tabular-nums">{sound.loaded}/{sound.count}</span></p>
    <JobBar value={sound.loaded / Math.max(1, sound.count) * 100} label={t("sound.measuring")} /></div>;
  const failed = <div role="alert" className="flex items-center gap-2 text-destructive">{t("pauses.failed")}<Button size="sm" variant="outline" onClick={sound.retry}>{t("pauses.retry")}</Button></div>;
  const finishEven = (value: number) => { setEven(null); if (leveling && value !== leveling.even) commit({ ...edit, leveling: { ...leveling, even: value } }); };
  const place = denoise && cueSelection(edit.parts, denoise.sample);

  return <ToolPanel icon={AudioWaveform} title={t("sound.title")} actions={treated(edit) &&
    <div className="flex items-center gap-2 text-xs text-muted-foreground"><span>{t("sound.compare")}</span>
      <ToolRadioButtonGroup className="w-40" ariaLabel={t("sound.compare")} value={original ? "original" : "result"} onValueChange={value => setOriginal(value === "original")}
        options={[{ value: "result", label: t("sound.result"), testId: "sound-result" }, { value: "original", label: t("sound.original"), testId: "sound-original" }]} />
    </div>}>
    <Treatment id="denoise" title={t("sound.denoise")} hint={edit.stems ? t("sound.denoise_mic") : t("sound.denoise_hint")} on={!!denoise || sound.seeking} disabled={disabled}
      onChange={on => { if (on) sound.seek(); else sound.drop(); }} state={denoise ? "on" : sound.seeking ? sound.failed ? "failed" : "seeking" : sound.missing ? "missing" : ""}>
      {denoise ? <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <div className="flex items-center gap-2 text-muted-foreground">{t("sound.strength")}
          <ToolRadioButtonGroup className="w-44" ariaLabel={t("sound.strength")} value={denoise.strength} disabled={disabled} onValueChange={strength => commit({ ...edit, denoise: { ...denoise, strength } })}
            options={(["light", "medium", "strong"] as const).map(value => ({ value, label: value === "light" ? t("sound.light") : value === "medium" ? t("sound.medium") : t("sound.strong"), testId: "sound-" + value }))} />
        </div>
        <div className="flex items-center gap-2 text-muted-foreground"><span title={t("sound.learn_hint")}>{t("sound.sample")}</span>
          <button type="button" data-testid="sound-sample" disabled={!place} title={t("sound.show_sample")} onClick={() => { stop(); if (place) change({ ...edit, selection: place, cursor: place.start }); }}
            className="rounded-sm font-mono text-[11px] tabular-nums text-foreground underline decoration-foreground/30 underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:no-underline">
            {formatTime((place ?? denoise.sample).start).slice(0, -2)} – {formatTime((place ?? denoise.sample).end).slice(0, -2)}</button>
          {learn}
        </div>
      </div> : sound.seeking ? sound.failed ? failed : progress
        : sound.missing ? <div role="status" className="flex flex-wrap items-center gap-2 text-amber-700 dark:text-amber-400"><span className="min-w-0 max-w-xl leading-5">{t("sound.no_sample")}</span>{learn}</div> : null}
    </Treatment>
    <Treatment id="leveling" title={t("sound.leveling")} hint={t("sound.leveling_hint")} on={!!leveling} disabled={disabled}
      onChange={on => commit({ ...edit, leveling: on ? START : null })} state={!leveling ? "" : sound.failed ? "failed" : sound.ready ? "on" : "measuring"}>
      {!leveling ? null : sound.failed ? failed : !sound.ready ? progress : <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <label className="flex items-center gap-2 text-muted-foreground">{t("sound.target")}
          <Select value={String(leveling.target)} disabled={disabled} onValueChange={value => commit({ ...edit, leveling: { ...leveling, target: +value } })}>
            <SelectTrigger size="sm" data-testid="sound-target" className="text-xs text-foreground"><SelectValue /></SelectTrigger>
            <SelectContent>{TARGETS.map(value => <SelectItem key={value} value={String(value)}>{t(TARGET_LABELS[value])} <span className="text-muted-foreground">{lufs(value).slice(0, -2)} LUFS</span></SelectItem>)}</SelectContent>
          </Select>
        </label>
        <div className="flex items-center gap-2 text-muted-foreground"><span title={t("sound.even_hint")}>{t("sound.even")}</span>
          <MediaSlider data-testid="sound-even" aria-label={t("sound.even")} title={t("sound.even_hint")} className="w-32" max={100} disabled={disabled} value={even ?? leveling.even}
            onChange={e => { stop(); setEven(+e.target.value); }} onPointerUp={e => finishEven(+e.currentTarget.value)} onKeyUp={e => finishEven(+e.currentTarget.value)}
            onBlur={e => { if (even !== null) finishEven(+e.target.value); }} onPointerCancel={() => setEven(null)} />
          <span className="w-9 tabular-nums text-foreground">{even ?? leveling.even}%</span>
        </div>
        {sound.curve && <span data-testid="sound-loudness" className="tabular-nums text-muted-foreground" title={t("sound.loudness_hint")}>{lufs(sound.curve.before)} → <span className="text-foreground">{lufs(sound.curve.after)}</span> LUFS</span>}
      </div>}
    </Treatment>
  </ToolPanel>;
}
