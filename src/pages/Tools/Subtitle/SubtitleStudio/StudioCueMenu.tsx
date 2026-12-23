import { useRef, type ComponentProps } from 'react';
import { keyText } from '@/lib/key-text';
import { ArrowDownToLine, ArrowUpToLine, AudioWaveform, BookmarkPlus, CheckCheck, CircleDashed, Clock3, Combine, Copy, Eraser, Languages, ListMusic, MoveHorizontal, PencilLine, Play, Scissors, Sparkles, Timer, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuPortal, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from '@/components/ui/dropdown-menu';
import type { DocumentPage } from '@/subtitle-studio/ipc-contract';
import { buildCueCopyText, type CueCopyMode } from '@/services/subtitle-studio/cue-copy';
import { consecutive, MERGE_LIMIT } from '@/subtitle-studio/cue-structure';
import './StudioCueCopy.css';

export type CueField = 'source' | 'target';
export type CueTrack = DocumentPage['translationTracks'][number];
export type CueMenuActions = {
  page: DocumentPage;
  track?: CueTrack;
  /** Why edits are unavailable (busy, translation running); undefined when editing is possible. */
  editBlocked?: string;
  canTranslate: boolean;
  onEdit: (cueId: string, field: CueField) => void;
  onTranslate: (cueIds: string[]) => void;
  /** Opens the AI revision dialog for the cues. */
  onRevise: (cueIds: string[]) => void;
  onClear: (cueIds: string[]) => void;
  onReview: (cueIds: string[], reviewed: boolean) => void;
  onDelete: (cueIds: string[]) => void;
  /** Merges consecutive cues into the first of them. */
  onMerge: (cueIds: string[]) => void;
  /** Edits one cue's start and end time in place. */
  onEditTiming: (cueId: string) => void;
  /** Moves the cues earlier or later by the same amount. */
  onShift: (cueIds: string[]) => void;
  /** Splits one cue in two at a place in its text. */
  onSplit: (cueId: string) => void;
  /** Adds a new cue before or after one. */
  onInsert: (cueId: string, position: 'before' | 'after') => void;
  onCopy: (cueId: string, text: string) => void;
  onRemember: (cueId: string) => void;
  /** Plays the cues' original audio; `ready` is false when the document has no usable media. */
  audio?: { ready: boolean; onPlay: (cueIds: string[]) => void;
    /** Plays from the cue to the end of the document, following along in the list. */
    onFollow: (cueId: string) => void;
    /** Recognizes the cues' original audio again with a local transcription model. */
    onRecognize: (cueIds: string[]) => void };
};

const copyLabels = {
  source: 'studio:copy_options.source',
  target: 'studio:copy_options.target',
  bilingual: 'studio:copy_options.bilingual',
} as const;

export const currentEntry = (track: CueTrack | undefined, cue: DocumentPage['cues'][number]) => {
  const entry = track?.entries[cue.id];
  return entry && entry.text.plain.trim() ? entry : undefined;
};

/** Clipboard text for several cues: one block per cue, blank line between them. */
export function copyCues(page: DocumentPage, track: CueTrack | undefined, cueIds: readonly string[], mode: CueCopyMode, timing: boolean): string | null {
  const ids = new Set(cueIds);
  const blocks = page.cues.filter(cue => ids.has(cue.id)).flatMap(cue => {
    const text = buildCueCopyText({ source: cue.source.plain, target: currentEntry(track, cue)?.text.plain, ...cue.timing }, mode, timing);
    return text === null ? [] : [text];
  });
  return blocks.length ? blocks.join('\n\n') : null;
}

function CueMenuItems({ targets, actions, timedTestId, onEditing }: { targets: readonly string[]; actions: CueMenuActions; timedTestId?: string; onEditing: () => void }) {
  const { t } = useTranslation();
  const { page, track, editBlocked } = actions;
  const ids = new Set(targets);
  const cues = page.cues.filter(cue => ids.has(cue.id));
  if (!cues.length) return null;
  const single = cues.length === 1 ? cues[0] : undefined;
  const cueIds = cues.map(cue => cue.id);
  const entries = cues.flatMap(cue => track?.entries[cue.id] ? [track.entries[cue.id]] : []);
  const translated = cues.some(cue => currentEntry(track, cue));
  const allReviewed = entries.length > 0 && entries.every(entry => entry.reviewStatus === 'reviewed');
  const stale = !!single && !!currentEntry(track, single) && track?.entries[single.id].sourceRevision !== single.sourceRevision;
  const translatable = cues.some(cue => cue.source.plain.trim());
  const deletesAll = cues.length >= page.summary.cueCount;
  const mergeable = cues.length >= 2 && cues.length <= MERGE_LIMIT && consecutive(cueIds, page.cues.map(cue => cue.id));
  const copy = (mode: CueCopyMode, timing: boolean) => {
    const text = copyCues(page, track, cueIds, mode, timing);
    if (text !== null) actions.onCopy(cueIds[0], text);
  };
  const choices = (timing: boolean) => (Object.keys(copyLabels) as CueCopyMode[]).map(mode =>
    <DropdownMenuItem key={mode} disabled={mode !== 'source' && !translated} onSelect={() => copy(mode, timing)}>
      {timing ? <Clock3 /> : <Copy />}{t(copyLabels[mode])}
    </DropdownMenuItem>);
  const edit = (field: CueField) => { onEditing(); actions.onEdit(single!.id, field); };
  return <>
    {cues.length > 1 && <><DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{t('studio:cue_menu.selected', { count: cues.length })}</DropdownMenuLabel><DropdownMenuSeparator /></>}
    {actions.audio && <>
      <DropdownMenuItem data-testid="studio-cue-play-menu" disabled={!actions.audio.ready} onSelect={() => actions.audio!.onPlay(cueIds)}>
        <Play />{t('studio:cue_audio.play')}<DropdownMenuShortcut>P</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuItem data-testid="studio-cue-follow-menu" disabled={!actions.audio.ready} onSelect={() => actions.audio!.onFollow(cueIds[0])}>
        <ListMusic />{t('studio:cue_listen.follow')}<DropdownMenuShortcut>{keyText('Shift+P')}</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>}
    {single && <>
      <DropdownMenuItem data-testid="studio-cue-edit-source" disabled={!!editBlocked} onSelect={() => edit('source')}><PencilLine />{t('studio:cue_menu.edit_source')}</DropdownMenuItem>
      {track && <DropdownMenuItem data-testid="studio-cue-edit-target" disabled={!!editBlocked} onSelect={() => edit('target')}><PencilLine />{t('studio:cue_menu.edit_target')}</DropdownMenuItem>}
      <DropdownMenuItem data-testid="studio-cue-edit-timing" disabled={!!editBlocked} onSelect={() => { onEditing(); actions.onEditTiming(single.id); }}><Timer />{t('studio:cue_structure.edit_timing')}<DropdownMenuShortcut>T</DropdownMenuShortcut></DropdownMenuItem>
      <DropdownMenuSeparator />
    </>}
    {cues.length > 1 && <DropdownMenuItem data-testid="studio-cue-merge" disabled={!!editBlocked || !mergeable} onSelect={() => actions.onMerge(cueIds)}>
      <Combine />{t('studio:cue_structure.merge')}<DropdownMenuShortcut>{keyText('Ctrl+M')}</DropdownMenuShortcut>
    </DropdownMenuItem>}
    <DropdownMenuItem data-testid="studio-cue-shift" disabled={!!editBlocked} onSelect={() => { onEditing(); actions.onShift(cueIds); }}><MoveHorizontal />{t('studio:cue_structure.shift')}</DropdownMenuItem>
    {cues.length > 0 && <>
      <DropdownMenuItem data-testid="studio-cue-split" disabled={!!editBlocked || !single} onSelect={() => { onEditing(); if (single) actions.onSplit(single.id); }}><Scissors />{t('studio:cue_split.menu')}</DropdownMenuItem>
      <DropdownMenuItem data-testid="studio-cue-insert-before" disabled={!!editBlocked} onSelect={() => { onEditing(); actions.onInsert(cues[0].id, 'before'); }}><ArrowUpToLine />{t('studio:cue_insert.menu_before')}</DropdownMenuItem>
      <DropdownMenuItem data-testid="studio-cue-insert-after" disabled={!!editBlocked} onSelect={() => { onEditing(); actions.onInsert(cues.at(-1)!.id, 'after'); }}><ArrowDownToLine />{t('studio:cue_insert.menu_after')}</DropdownMenuItem>
    </>}
    {(cues.length > 1 || !single) && <DropdownMenuSeparator />}
    <DropdownMenuItem data-testid="studio-cue-translate" disabled={!!editBlocked || !actions.canTranslate || !translatable} onSelect={() => actions.onTranslate(cueIds)}>
      <Languages />{t(track && translated ? 'studio:cue_menu.retranslate' : 'studio:cue_menu.translate')}
    </DropdownMenuItem>
    <DropdownMenuItem data-testid="studio-cue-revise" disabled={!!editBlocked} onSelect={() => { onEditing(); actions.onRevise(cueIds); }}>
      <Sparkles />{t('studio:cue_menu.revise')}
    </DropdownMenuItem>
    {actions.audio && <DropdownMenuItem data-testid="studio-cue-recognize-menu" disabled={!actions.audio.ready} onSelect={() => { onEditing(); actions.audio!.onRecognize(cueIds); }}>
      <AudioWaveform />{t('studio:cue_recognize.menu')}
    </DropdownMenuItem>}
    {track && <>
      <DropdownMenuItem data-testid="studio-cue-review" disabled={!!editBlocked || !entries.length} onSelect={() => actions.onReview(cueIds, !allReviewed)}>
        {allReviewed ? <CircleDashed /> : <CheckCheck />}{t(allReviewed ? 'studio:cue_menu.unreview' : 'studio:cue_menu.review')}
      </DropdownMenuItem>
      <DropdownMenuItem data-testid="studio-cue-clear" disabled={!!editBlocked || !entries.length} onSelect={() => actions.onClear(cueIds)}><Eraser />{t('studio:cue_menu.clear_translation')}</DropdownMenuItem>
    </>}
    <DropdownMenuSeparator />
    {choices(false)}
    <DropdownMenuSub>
      <DropdownMenuSubTrigger><Clock3 />{t('studio:copy_options.with_time')}</DropdownMenuSubTrigger>
      <DropdownMenuPortal><DropdownMenuSubContent className="studio-copy-menu" data-testid={timedTestId}>
        {choices(true)}
        {cues.some(cue => cue.timing.endMs === null) && <p className="studio-copy-hint">{t('studio:copy_options.start_only')}</p>}
      </DropdownMenuSubContent></DropdownMenuPortal>
    </DropdownMenuSub>
    {single && <DropdownMenuItem data-testid="studio-remember-term" onSelect={() => actions.onRemember(single.id)}><BookmarkPlus />{t('materials:remember')}</DropdownMenuItem>}
    <DropdownMenuSeparator />
    <DropdownMenuItem data-testid="studio-cue-delete" variant="destructive" disabled={!!editBlocked || deletesAll} onSelect={() => actions.onDelete(cueIds)}>
      <Trash2 />{t(cues.length > 1 ? 'studio:cue_menu.delete_many' : 'studio:cue_menu.delete')}<DropdownMenuShortcut>{keyText('Del')}</DropdownMenuShortcut>
    </DropdownMenuItem>
    {(editBlocked || deletesAll || (cues.length > 1 && !mergeable) || (single && (!translated || stale)) || (actions.audio && !actions.audio.ready)) && <DropdownMenuSeparator />}
    {editBlocked && <p className="studio-copy-hint" role="note">{editBlocked}</p>}
    {!editBlocked && cues.length > 1 && !mergeable && <p className="studio-copy-hint" role="note">{t(cues.length > MERGE_LIMIT ? 'studio:cue_structure.merge_too_many' : 'studio:cue_structure.merge_not_adjacent', { count: MERGE_LIMIT })}</p>}
    {!editBlocked && deletesAll && <p className="studio-copy-hint" role="note">{t('studio:cue_menu.keep_one')}</p>}
    {single && (!translated || stale) && <p className="studio-copy-hint" role="note">{t(stale ? 'studio:copy_options.stale' : 'studio:copy_options.no_translation')}</p>}
    {actions.audio && !actions.audio.ready && <p className="studio-copy-hint" role="note">{t('studio:cue_audio.errors.no_media')}</p>}
  </>;
}

/**
 * Actions for one cue or the selected cues, shared by the row button and the
 * right-click menu. Starting an inline edit keeps focus in the editor instead
 * of returning it to the trigger, which would blur and save the editor at once.
 */
export function StudioCueMenuContent({ targets, actions, timedTestId, restoreFocus, ...props }: Omit<ComponentProps<typeof DropdownMenuContent>, 'children' | 'onCloseAutoFocus'> & {
  targets: () => readonly string[];
  actions: CueMenuActions;
  timedTestId?: string;
  restoreFocus?: () => void;
}) {
  const editing = useRef(false);
  return <DropdownMenuContent {...props} className={['studio-copy-menu studio-cue-menu', props.className].filter(Boolean).join(' ')} onCloseAutoFocus={event => {
    if (editing.current) { editing.current = false; event.preventDefault(); }
    else if (restoreFocus) { event.preventDefault(); restoreFocus(); }
  }}>
    <CueMenuItems targets={targets()} actions={actions} timedTestId={timedTestId} onEditing={() => { editing.current = true; }} />
  </DropdownMenuContent>;
}
