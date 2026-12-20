import { useTranslation } from "react-i18next";
import { roles, type Mix } from "@/audio-recorder/contract";
import type { RecorderController, RecorderLevel } from "@/services/audio-recorder/controller";
import { Waveform } from "./Waveform";

export function DualMixer({ controller, level, mix, change, locked, live }: {
  controller: RecorderController; level: RecorderLevel; mix: Mix; change: (value: Mix) => void; locked: boolean; live: boolean;
}) {
  const { t } = useTranslation("recorder");
  const db = (peak: number) => peak > 0 ? (20 * Math.log10(peak)).toFixed(1) + " dB" : "−∞ dB";
  return <div className="w-full space-y-2 text-xs" data-testid="dual-mixer">
    {roles.map((role, i) => {
      const label = role === "system" ? t("input.system") : t("input.source");
      const missing = live && !!((level.dual?.missing ?? 0) & (i + 1));
      return <div key={role} className="grid grid-cols-[minmax(0,1fr)_minmax(100px,35%)] items-center gap-4">
        <div className="min-w-0">
          <div className="flex justify-between gap-1">
            <span className="truncate font-medium">{label}</span>
            <span className="tabular-nums text-muted-foreground" data-testid={"dual-level-" + role}>
              {missing ? t("dual.lost") : db(live ? level.dual?.[role] ?? 0 : 0)}
            </span>
          </div>
          <Waveform role={i === 0 ? 0 : 1} controller={controller} live={live} className={i === 0 ? "h-8 text-[var(--tool-media)]" : "h-8 text-sky-600 dark:text-sky-400"} />
        </div>
        <label className="flex min-w-0 items-center gap-2">
          <input type="range" min={0} max={200} value={mix[role]} disabled={locked} aria-label={label} data-testid={"dual-gain-" + role}
            className={role === "system" ? "min-w-0 flex-1 accent-[var(--tool-media)]" : "min-w-0 flex-1 accent-sky-600"} onChange={e => change({ ...mix, [role]: +e.target.value })} />
          <span className="w-9 text-right tabular-nums">{mix[role]}%</span>
        </label>
      </div>;
    })}
    <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
      <label className="flex items-center gap-2"><input type="checkbox" data-testid="dual-keep" disabled={locked} checked={mix.keepTracks}
        onChange={e => change({ ...mix, keepTracks: e.target.checked })} />{t("dual.keep")}</label>
      <span className="tabular-nums" data-testid="dual-peak">{t("dual.peak")} {db(live ? Math.max(...level.peak) : 0)}</span>
    </div>
    <p className="leading-5 text-muted-foreground">{mix.keepTracks ? t("dual.space") : t("dual.only")}</p>
    {(!mix.system && !mix.input || (live ? level.dual?.clipped : mix.system + mix.input > 100)) &&
      <p className="text-amber-700 dark:text-amber-400" role="status">{mix.system || mix.input ? t("editor.clipping") : t("editor.silent")}</p>}
  </div>;
}
