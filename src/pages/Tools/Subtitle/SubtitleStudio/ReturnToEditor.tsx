import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ScrollableDialog, ScrollableDialogHeader, ScrollableDialogFooter, DialogTitle, DialogDescription } from '@/components/qiuye-ui/scrollable-dialog';
import { getStudioTranscriptionController } from '@/services/subtitle-studio/transcription-controller';
import { AUDIO_EDITOR_ROUTE, VIDEO_TRIMMER_ROUTE } from '@/constants/router';
import type { DocumentPage } from '@/subtitle-studio/ipc-contract';
import type { ReturnAnswer } from '@/subtitle-studio/editor-return-contract';
import { formatStudioTrackName } from './StudioControls';

type Review = Extract<ReturnAnswer, { kind: 'review' }>;
type Issue = Extract<ReturnAnswer, { kind: 'error' }>['reason'];

/** Appears only after the user opened this exact transcription through the document library. */
export function ReturnToEditor({ page, busy }: { page: DocumentPage; busy: boolean }) {
  const { t } = useTranslation('recorder');
  const navigate = useNavigate();
  const [choice, choose] = useState('original');
  const [working, setWorking] = useState(false);
  const [review, setReview] = useState<Review>();
  const [issue, setIssue] = useState<Issue>();
  const live = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const { id, revision } = page.summary;
  const editor = getStudioTranscriptionController().editorFor(id);
  if (!editor || page.summary.origin.format !== 'media') return null;
  const { token, tool, ordinal } = editor;
  const api = tool === 'video' ? window.videoTrimmer : window.audioEditor;
  if (!api?.supported) return null;
  const route = tool === 'video' ? VIDEO_TRIMMER_ROUTE : AUDIO_EDITOR_ROUTE;
  const action = t(tool === 'video' ? 'backToEdit.video' : 'backToEdit.audio');
  const label = (index: number) => {
    const item = page.translationTracks[index];
    return formatStudioTrackName(item.language, index, t('backToEdit.translation'), item.name);
  };
  const problems = {
    source: t('backToEdit.sourceChanged'), track: t('backToEdit.trackChanged'),
    revision: t('backToEdit.revisionChanged'), translation: t('backToEdit.incomplete'),
    timing: t('backToEdit.timing'), write: t('editor.saveError'),
  };
  async function send(confirmation?: string) {
    if (working || busy || !api) return;
    setWorking(true); setIssue(undefined);
    try {
      const answer = await api.acceptTranscript({ token, documentId: id, revision,
        ...(choice === 'original' ? {} : { translation: choice }), ...(confirmation ? { confirmation } : {}) });
      if (!live.current) return;
      if (answer.kind === 'review') setReview(answer);
      else if (answer.kind === 'error') { setReview(undefined); setIssue(answer.reason); }
      else navigate(route);
    } catch { if (live.current) { setReview(undefined); setIssue('source'); } }
    finally { if (live.current) setWorking(false); }
  }
  return <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2 text-xs" data-testid="return-editor-panel">
    <span className="text-muted-foreground">{t('backToEdit.link', { trackNumber: ordinal })}</span>
    <Select value={choice} disabled={busy || working} onValueChange={value => { choose(value); setIssue(undefined); }}>
      <SelectTrigger size="sm" className="max-w-52 text-xs" aria-label={t('backToEdit.language')} data-testid="return-editor-language"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="original">{t('backToEdit.sourceText')}</SelectItem>
        {page.translationTracks.map((track, index) => <SelectItem key={track.id} value={track.id}>{label(index)}</SelectItem>)}
      </SelectContent>
    </Select>
    <Button size="sm" variant="outline" data-testid="return-editor" disabled={busy || working} onClick={() => void send()}>
      {working ? <LoaderCircle className="animate-spin" /> : <ArrowLeft />}{action}
    </Button>
    {issue && <p className="w-full text-destructive" role="alert">{problems[issue]}</p>}
    <ScrollableDialog open={!!review} onOpenChange={open => { if (!open && !working) setReview(undefined); }}>
      <ScrollableDialogHeader>
        <DialogTitle className="text-sm">{action}</DialogTitle>
        <DialogDescription className="text-xs leading-5">{review ? [t('backToEdit.review', { lines: review.lines }),
          review.skipped && t('backToEdit.skipped', { amount: review.skipped }), review.replaces && t('backToEdit.replace')].filter(Boolean).join(' ') : ''}</DialogDescription>
      </ScrollableDialogHeader>
      <ScrollableDialogFooter className="p-3">
        <Button size="sm" variant="outline" disabled={working} onClick={() => setReview(undefined)}>{t('editor.cancel')}</Button>
        <Button size="sm" variant={review?.replaces ? 'destructive' : 'default'} data-testid="return-editor-confirm" disabled={!review || working || busy}
          onClick={() => { if (review) void send(review.confirmation); }}>{t(review?.replaces ? 'backToEdit.confirmReplace' : 'backToEdit.use')}</Button>
      </ScrollableDialogFooter>
    </ScrollableDialog>
  </div>;
}
