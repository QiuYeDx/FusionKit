import { Bookmark, Play, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { clipName, duration, formatTime, length, slice, type Edit, type Span } from "@/audio-editor/timeline";
import { cueSelection, favoriteClips, type Favorite } from "@/media-editing/timeline";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ToolPanel } from "../../_shared/ui/ToolPanel";
import { StudioIconButton } from "../../Subtitle/SubtitleStudio/StudioControls";

export function Favorites({ edit, commit, review, add, disabled, play, use }: {
  edit: Edit; commit: (edit: Edit) => void; add: (ranges: Span[]) => void;
  review: (range: Span) => void; disabled: boolean; play: boolean; use: () => void;
}) {
  const { t } = useTranslation("recorder");
  const items = edit.favorites ?? [];
  const chosen = favoriteClips(edit);
  const update = (index: number, changes: Partial<Favorite> | null) => commit({ ...edit, favorites: items.flatMap((item, i) =>
    i !== index ? [item] : changes ? [{ ...item, ...changes }] : []) });
  return <ToolPanel icon={Bookmark} title={t("favorites.title")} bodyClassName="text-xs"
    badge={chosen.length > 0 && <span className="text-xs text-muted-foreground">{t("favorites.chosen", { amount: chosen.length, time: formatTime(duration(chosen)) })}</span>}
    actions={<div className="flex flex-wrap gap-1">
      <Button size="sm" variant="outline" data-testid="favorite-add" disabled={disabled || !length(edit.selection)} onClick={() => {
        const ranges = slice(edit.parts, edit.selection.start, edit.selection.end);
        if (ranges.length) add([{ start: ranges[0].start, end: ranges.at(-1)!.end }]);
      }}>{t("favorites.add")}</Button>
      {items.length > 0 && <Button size="sm" data-testid="favorite-export" disabled={disabled || !chosen.length} onClick={use}>{t("favorites.prepare")}</Button>}
    </div>}>
    {!items.length ? <p className="p-3 text-muted-foreground">{t("favorites.hint")}</p> :
      <div className="max-h-56 space-y-1 overflow-auto p-2">
        {items.map((item, i) => {
          const range = cueSelection(edit.parts, item);
          const label = t("editor.piece_name", { number: i + 1 });
          return <div key={item.start + "-" + item.end} className="flex flex-wrap items-center gap-2 rounded-md px-1.5 py-1 hover:bg-muted/60" data-testid="favorite-row">
            <Checkbox checked={item.enabled && !!range} disabled={disabled || !range} aria-label={item.name || label}
              onCheckedChange={value => update(i, { enabled: value === true })} />
            <Input key={item.name} className="h-7 min-w-32 flex-1 text-xs" placeholder={label} maxLength={20} aria-label={label} defaultValue={item.name} disabled={disabled}
              onBlur={e => { const name = clipName(e.target.value); e.target.value = name; if (name !== item.name) update(i, { name }); }}
              onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); e.currentTarget.value = item.name; e.currentTarget.blur(); }
                if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur(); }} />
            <span className="font-mono text-[11px] text-muted-foreground">{formatTime(item.start)} – {formatTime(item.end)}</span>
            <span className="tabular-nums">{range ? formatTime(length(range)) : t("favorites.removed")}</span>
            <StudioIconButton label={t("trim.playRange")} disabled={disabled || !range || !play}
              onClick={() => range && review(range)}><Play /></StudioIconButton>
            <StudioIconButton label={t("favorites.remove")} disabled={disabled} onClick={() => update(i, null)}><X /></StudioIconButton>
          </div>;
        })}
      </div>}
  </ToolPanel>;
}
