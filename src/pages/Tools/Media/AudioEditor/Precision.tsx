import { useTranslation } from "react-i18next";
import { StepBack, StepForward, Minus, Plus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { duration, length, RATE, type Edit } from "@/audio-editor/timeline";
import { adjustSelection, nextBoundary } from "@/media-editing/review";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";

export function Precision({ edit, at, commit, move, scrub, setScrub, blocked }: {
  edit: Edit; at: number; commit: (next: Edit) => void; move: (next: Edit) => void;
  scrub: boolean; setScrub: (value: boolean) => void; blocked: boolean;
}) {
  const { t } = useTranslation("recorder");
  const [step, setStep] = useState(10);
  const adjust = (edge: "start" | "end", delta: number) => {
    const selection = adjustSelection(edit.selection, edge, delta * RATE / 1000, duration(edit.parts));
    move({ ...edit, selection, cursor: selection[edge] });
  };
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t px-4 py-2 text-xs">
    <div className="flex items-center gap-1">
      <StudioIconButton label={t("fine.previous")} data-testid="editor-prev-cut" onClick={() => move({ ...edit, cursor: nextBoundary(edit, at, -1) })}><StepBack /></StudioIconButton>
      <StudioIconButton label={t("fine.next")} data-testid="editor-next-cut" onClick={() => move({ ...edit, cursor: nextBoundary(edit, at, 1) })}><StepForward /></StudioIconButton>
    </div>
    <Select value={String(step)} onValueChange={v => setStep(+v)}>
      <SelectTrigger aria-label={t("fine.step")} size="sm" className="text-xs"><SelectValue /></SelectTrigger>
      <SelectContent>{[1, 10, 50, 100].map(n => <SelectItem key={n} value={String(n)}>{n} ms</SelectItem>)}</SelectContent>
    </Select>
    {(["start", "end"] as const).map(edge => {
      const label = t(edge === "start" ? "editor.start" : "editor.end");
      return <span key={edge} className="flex items-center gap-1">{label}
        {([-1, 1] as const).map(sign => <Button key={sign} size="icon-sm" variant="ghost" disabled={!length(edit.selection)}
          data-testid={"editor-" + edge + (sign < 0 ? "-earlier" : "-later")} aria-label={label + (sign < 0 ? " −" : " +") + step + " ms"}
          onClick={() => adjust(edge, step * sign)}>{sign < 0 ? <Minus /> : <Plus />}</Button>)}
      </span>;
    })}
    <label className="flex items-center gap-2"><Switch size="sm" checked={scrub} disabled={blocked} onCheckedChange={setScrub} />{t("fine.scrub")}</label>
    <label className="flex items-center gap-2"><Switch size="sm" checked={!!edit.softenCuts} onCheckedChange={softenCuts => commit({ ...edit, softenCuts })} />{t("fine.soften")}</label>
    <label className="flex items-center gap-1.5">{t("fine.edge")}
      <Select value={String(edit.selectionFade ?? 0)} onValueChange={v => commit({ ...edit, selectionFade: +v })}>
        <SelectTrigger data-testid="editor-selection-fade" size="sm" className="text-xs"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="0">{t("fine.timeline")}</SelectItem>
          {[10, 50, 200, 500, 1000].map(ms => <SelectItem key={ms} value={String(ms * RATE / 1000)}>{ms} ms</SelectItem>)}
        </SelectContent>
      </Select>
    </label>
  </div>;
}
