import { useState } from "react";
import { useTranslation } from "react-i18next";
import { formatTime, MAX_NAME, type Clip } from "@/audio-editor/timeline";
import { pieceSuffix } from "@/media-editing/names";
import { Input } from "@/components/ui/input";

function PieceName({ clip, index, count, stem, extension, seconds, disabled, onChange }: {
  clip: Clip; index: number; count: number; stem: string; extension: string; seconds: number; disabled: boolean; onChange: (text: string) => void;
}) {
  const { t } = useTranslation("recorder");
  const [value, setValue] = useState<string | null>(null);
  const name = value ?? clip.name;
  const file = stem + pieceSuffix(stem, index, count, name) + "." + extension;
  return <div data-testid="editor-piece" className="flex min-w-0 items-center gap-2.5 text-xs">
    <Input data-testid="editor-piece-name" className="h-7 w-44 shrink-0 text-xs md:text-xs" value={name} maxLength={MAX_NAME / 2} disabled={disabled} placeholder={t("editor.piece_name", { number: index + 1 })} aria-label={t("editor.piece_name", { number: index + 1 })}
      onChange={e => setValue(e.target.value)} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.stopPropagation(); setValue(null); } }}
      onBlur={() => { if (value !== null && value !== clip.name) onChange(value); setValue(null); }} />
    <span className="min-w-0 flex-1 truncate text-muted-foreground" title={file}>{file}</span>
    <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">{formatTime(seconds)}</span>
  </div>;
}

/** The files an edit is saved as in pieces, each with a name of its own if wanted. `stem`: what they all begin with. */
export function PieceNames<T extends Clip>({ pieces, stem, extension, lengthOf, disabled, onChange }: {
  pieces: T[]; stem: string; extension: string; /** How long a piece is once saved, unless as long as on the timeline. */
  lengthOf?: (clip: T, index: number) => number; disabled: boolean; onChange: (clip: T, text: string) => void;
}) {
  return <div className="max-h-60 space-y-1.5 overflow-auto rounded-md border p-2">
    {pieces.map((clip, i) => <PieceName key={clip.source.start + "-" + i} clip={clip} index={i} count={pieces.length} stem={stem} extension={extension}
      seconds={lengthOf?.(clip, i) ?? clip.end - clip.start} disabled={disabled} onChange={text => onChange(clip, text)} />)}
  </div>;
}
