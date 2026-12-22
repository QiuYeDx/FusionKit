import { useState } from "react";
import { RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { roles, type Role } from "@/audio-recorder/contract";
import { muteRange, type Edit } from "@/audio-editor/timeline";
import { Button } from "@/components/ui/button";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";
import { MediaSlider } from "../_shared/controls";

export function StemMixer({ edit, commit, stop }: { edit: Edit; commit: (next: Edit) => void; stop: () => void }) {
  const { t } = useTranslation("recorder");
  const stems = edit.stems!;
  const [moving, setMoving] = useState<{ role: Role; value: number } | null>(null);
  return <div className="space-y-1 border-t px-4 py-2.5">
    {roles.map(role => {
      const stem = stems[role];
      const other = role === "system" ? "input" : "system";
      const label = role === "system" ? t("input.system") : t("input.source");
      const apply = (value: Partial<typeof stem>) => commit({ ...edit, stems: { ...stems, [role]: { ...stem, ...value } } });
      const finish = (gain: number) => { setMoving(null); if (gain !== stem.gain) apply({ gain }); };
      const muted = muteRange(edit, role);
      const solo = !stem.muted && stems[other].muted;
      const gain = moving?.role === role ? moving.value : stem.gain;
      return <div key={role} className="flex flex-wrap items-center gap-2 text-xs">
        <span className="flex w-24 items-center gap-1.5"><i className={role === "system" ? "size-2 rounded-full bg-[var(--tool-media)]" : "size-2 rounded-full bg-sky-600 dark:bg-sky-400"} />{label}</span>
        <MediaSlider aria-label={label} value={gain} data-testid={"stem-gain-" + role} className="min-w-20 flex-1" tone={role === "input" ? "input" : undefined} title={t("editor.reset_gain")}
          onChange={e => { stop(); setMoving({ role, value: +e.target.value }); }} onPointerUp={e => finish(+e.currentTarget.value)} onDoubleClick={() => finish(100)}
          onKeyUp={e => finish(+e.currentTarget.value)} onPointerCancel={() => setMoving(null)} onBlur={e => { if (moving) finish(+e.currentTarget.value); }} />
        <span className="w-10 text-right tabular-nums text-muted-foreground">{gain}%</span>
        <Button size="sm" variant={stem.muted ? "default" : "outline"} data-testid={"stem-mute-" + role} aria-pressed={stem.muted} onClick={() => apply({ muted: !stem.muted })}>{t("editor.mute")}</Button>
        <Button size="sm" variant={solo ? "default" : "outline"} data-testid={"stem-solo-" + role} aria-pressed={solo} onClick={() => commit({ ...edit, stems: {
          ...stems, [role]: { ...stem, muted: false }, [other]: { ...stems[other], muted: !solo },
        } })}>{t("dual.solo")}</Button>
        <Button size="sm" variant="outline" data-testid={"stem-range-" + role} disabled={!muted} onClick={() => { if (muted) commit(muted); }}>{t("dual.range")}</Button>
        <StudioIconButton label={t("dual.clear")} disabled={!stem.silence.length} onClick={() => apply({ silence: [] })}><RotateCcw /></StudioIconButton>
      </div>;
    })}
  </div>;
}
