import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Camera, Check, Crop as CropIcon, FlipHorizontal2, RotateCcw, RotateCw, Volume2, VolumeX } from "lucide-react";
import { cropOf, outputSize, partOf, PLAIN, shaped, shapeOf, SPEEDS, turned, unturned, type Look, type Picture } from "@/media-editing/look";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";
import { MediaSlider, Swap } from "../_shared/controls";
import { settled } from "../_shared/settled";

const SHAPES = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1, "4:3": 4 / 3, "3:4": 3 / 4 } as const;
const FADES = [0, 0.5, 1, 2, 3, 5];
export type Shape = "free" | "source" | keyof typeof SHAPES;
/** The held shape in parts of the turned picture, as the crop works with it. */
export function ratioOf(shape: Shape, picture: Picture, look: Look) {
  return shape === "free" ? null : shape === "source" ? 1 : SHAPES[shape] / shapeOf(picture, look);
}

/** Under the picture: crop, turn, mirror, speed, volume and a still; while cropping, the shapes to choose from. */
export const LookBar = settled(function LookBar({ picture, look, commit, cropping, setCropping, shape, setShape, sound, disabled, shoot, fades, setFade }: {
  picture: Picture; look: Look; commit: (look: Look) => void; cropping: boolean; setCropping: (on: boolean) => void; shape: Shape; setShape: (shape: Shape) => void;
  sound: boolean; disabled: boolean; shoot: () => void;
  /** In seconds. */
  fades: { in: number; out: number }; setFade: (side: "in" | "out", seconds: number) => void;
}) {
  const { t } = useTranslation("recorder");
  const [volume, setVolume] = useState<number | null>(null);
  const size = outputSize(look, picture);
  const finish = (value: number) => { setVolume(null); if (value !== look.volume) commit({ ...look, volume: value }); };
  function choose(next: Shape) {
    setShape(next);
    const ratio = ratioOf(next, picture, look);
    if (ratio) commit({ ...look, crop: cropOf(unturned(shaped(turned(partOf(look.crop, picture), look), ratio), look), picture) });
  }
  const turn = (by: number) => commit({ ...look, rotate: ((look.rotate + (look.flip ? -by : by) + 360) % 360) as Look["rotate"] });
  return <div className="relative border-t px-3 py-2">
    <Swap id={cropping ? "crop" : "look"} className="flex min-h-7 flex-wrap items-center gap-x-4 gap-y-2 text-xs">
      {cropping ? <>
        <div role="radiogroup" aria-label={t("look.shape")} className="flex flex-wrap items-center gap-1">
          {(["free", "source", ...Object.keys(SHAPES)] as Shape[]).map(value => <button key={value} type="button" role="radio" aria-checked={shape === value} data-testid={"trim-shape-" + value} onClick={() => choose(value)}
            className="h-7 rounded-md border border-transparent px-2.5 tabular-nums text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-checked:border-[color-mix(in_oklab,var(--tool-media)_45%,var(--border))] aria-checked:bg-[color-mix(in_oklab,var(--tool-media)_10%,transparent)] aria-checked:text-foreground">
            {value === "free" ? t("look.free") : value === "source" ? t("look.source_shape") : value}</button>)}
        </div>
        <span data-testid="trim-crop-size" className="font-mono tabular-nums text-muted-foreground">{size.width} × {size.height}</span>
        <div className="ml-auto flex items-center gap-1.5">
          <Button size="sm" variant="ghost" data-testid="trim-crop-reset" disabled={!look.crop} onClick={() => { setShape("free"); commit({ ...look, crop: null }); }}>{t("look.whole")}</Button>
          <Button size="sm" data-testid="trim-crop-done" onClick={() => setCropping(false)}><Check />{t("look.done")}</Button>
        </div>
      </> : <>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="outline" data-testid="trim-crop-start" disabled={disabled} className={cn(look.crop && "border-[color-mix(in_oklab,var(--tool-media)_45%,var(--border))]")} onClick={() => setCropping(true)}><CropIcon />{t("look.crop")}</Button>
          <StudioIconButton label={t("look.left")} data-testid="trim-turn-left" disabled={disabled} onClick={() => turn(-90)}><RotateCcw /></StudioIconButton>
          <StudioIconButton label={t("look.right")} data-testid="trim-turn-right" disabled={disabled} onClick={() => turn(90)}><RotateCw /></StudioIconButton>
          <StudioIconButton label={t("look.flip")} data-testid="trim-flip" aria-pressed={look.flip} disabled={disabled} onClick={() => commit({ ...look, flip: !look.flip })}><FlipHorizontal2 /></StudioIconButton>
        </div>
        <label className="flex items-center gap-2 text-muted-foreground">{t("look.speed")}
          <Select value={String(look.speed)} disabled={disabled} onValueChange={value => commit({ ...look, speed: +value })}>
            <SelectTrigger size="sm" data-testid="trim-speed" className="text-xs tabular-nums text-foreground"><SelectValue /></SelectTrigger>
            <SelectContent>{SPEEDS.map(value => <SelectItem key={value} value={String(value)}>{value / 100}×</SelectItem>)}</SelectContent>
          </Select>
        </label>
        <div className={cn("flex items-center gap-1.5", !sound && "opacity-45")}>
          <StudioIconButton label={t("editor.mute")} aria-pressed={look.volume === 0} disabled={disabled || !sound} onClick={() => finish(look.volume ? 0 : 100)}>{look.volume ? <Volume2 /> : <VolumeX />}</StudioIconButton>
          <MediaSlider data-testid="trim-volume" aria-label={t("editor.volume")} title={t("editor.reset_gain")} className="w-28" disabled={disabled || !sound} value={volume ?? look.volume}
            onChange={e => setVolume(+e.target.value)} onPointerUp={e => finish(+e.currentTarget.value)} onKeyUp={e => finish(+e.currentTarget.value)} onDoubleClick={() => finish(PLAIN.volume)}
            onBlur={e => { if (volume !== null) finish(+e.target.value); }} onPointerCancel={() => setVolume(null)} />
          <span className="w-9 tabular-nums text-muted-foreground">{volume ?? look.volume}%</span>
        </div>
        {(["in", "out"] as const).map(side => <label key={side} className="flex items-center gap-2 text-muted-foreground">{side === "in" ? t("editor.fadeIn") : t("editor.fadeOut")}
          <Select value={String(fades[side])} disabled={disabled} onValueChange={value => setFade(side, +value)}>
            <SelectTrigger size="sm" data-testid={"trim-fade-" + side} className="text-xs tabular-nums text-foreground"><SelectValue /></SelectTrigger>
            <SelectContent>{FADES.map(value => <SelectItem key={value} value={String(value)}>{value ? t("settings.seconds", { value }) : t("editor.fade_off")}</SelectItem>)}</SelectContent>
          </Select>
        </label>)}
        <Button size="sm" variant="ghost" className="ml-auto" data-testid="trim-shoot" disabled={disabled} onClick={shoot}><Camera />{t("look.shoot")}</Button>
      </>}
    </Swap>
  </div>;
});
