import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion } from "motion/react";
import { Pause, Play, X } from "lucide-react";
import { formatTime, length, parseTime, type Span } from "@/audio-editor/timeline";
import { Input } from "@/components/ui/input";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";
import { showToast } from "@/utils/toast";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";
import { FADE, Swap } from "./controls";

export function TimeField({ label, frame, onChange, id }: { label: string; frame: number; onChange: (n: number) => void; id: string }) {
  const [value, setValue] = useState<string | null>(null);
  const { t } = useTranslation("recorder");
  return <label className="flex items-center gap-1.5 text-xs text-muted-foreground">{label}
    <Input data-testid={"editor-" + id} className="h-7 w-[104px] bg-card px-2 text-center font-mono text-xs tabular-nums text-foreground md:text-xs" value={value ?? formatTime(frame)}
      onChange={e => setValue(e.target.value)} onFocus={e => e.target.select()}
      onBlur={() => {
        if (value === null) return;
        const next = parseTime(value);
        if (next === null) showToast(t("editor.invalid"), "error");
        else onChange(next);
        setValue(null);
      }} onKeyDown={e => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") { e.stopPropagation(); setValue(null); }
      }} />
  </label>;
}

/** The selection and all that can be done with it, right under the timeline; it lights up once there is one. */
export function SelectionBar({ selection, mark, clear, children }: {
  selection: Span; mark: (side: "start" | "end", value: number) => void; clear: () => void; children: ReactNode;
}) {
  const { t } = useTranslation("recorder");
  const active = length(selection) > 0;
  return <div data-testid="editor-selection" data-active={active || undefined}
    className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-4 py-2.5 transition-colors duration-200 data-active:bg-[color-mix(in_oklab,var(--tool-media)_6%,transparent)]">
    <TimeField id="start" label={t("editor.start")} frame={selection.start} onChange={n => mark("start", n)} />
    <TimeField id="end" label={t("editor.end")} frame={selection.end} onChange={n => mark("end", n)} />
    <div className="relative flex min-h-7 items-center">
      <Swap id={active ? "selection" : "hint"} className="flex items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
        {active ? <><span>{t("editor.selected")} <span className="font-mono tabular-nums text-foreground">{formatTime(length(selection))}</span></span>
          <StudioIconButton label={t("editor.clear")} data-testid="editor-clear" onClick={clear}><X /></StudioIconButton></> : t("editor.select_hint")}
      </Swap>
    </div>
    <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">{children}</div>
  </div>;
}

/** Play turns into pause in place. */
export function PlayIcon({ playing }: { playing: boolean }) {
  const reduce = useReducedMotionPreference();
  return <span aria-hidden className="relative inline-flex size-4 items-center justify-center">
    <AnimatePresence initial={false}>
      <motion.span key={playing ? "pause" : "play"} className="absolute inset-0 flex items-center justify-center"
        initial={{ opacity: 0, scale: reduce ? 1 : 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: reduce ? 1 : 0.6 }} transition={{ ...FADE, duration: 0.14 }}>
        {playing ? <Pause className="fill-current" /> : <Play className="fill-current" />}
      </motion.span>
    </AnimatePresence>
  </span>;
}
