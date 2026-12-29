import { describe, expect, it, vi } from 'vitest';
import { acceptTranscript, studioCaptions, StudioReturn, type StudioReader } from '../../electron/main/media-editing/studio-return';
import { sourceDigest } from '../../electron/main/subtitle-studio/translation-planner';
import type { Captions } from '../../src/media-editing/timeline';
import { RATE } from '../../src/audio-editor/timeline';

const documentId = 'd38fa0b7-70b0-4935-92a9-93c8b06f5158';
const translation = '18c95db4-6b57-4d24-bfe8-c4d03a5d0306';
function makeDocument() {
  const doc = {
    id: documentId, revision: 1, schemaVersion: 2, origin: { displayName: 'clip.mkv', audioTrack: { ordinal: 2 }, durationMs: 4000 },
    cues: [[0, 300], [400, 1000], [1500, 2200], [3500, 3900]].map(([startMs, endMs], i) =>
      ({ id: String(i), sourceRevision: 1, source: { plain: 'line ' + i }, timing: { startMs, endMs } })),
    translationTracks: [{ id: translation, language: 'en', entries: {} }],
  } as unknown as Awaited<ReturnType<StudioReader>>;
  for (const cue of doc.cues) doc.translationTracks[0].entries[cue.id] = {
    sourceRevision: 1, sourceHash: sourceDigest(cue), origin: 'human', reviewStatus: 'reviewed',
    text: { ...cue.source, plain: 'translated ' + cue.id },
  };
  return doc;
}

describe('Studio return to an open media edit', () => {
  it('uses container-zero time, clips both ends, and never substitutes original lines for stale translation', () => {
    const doc = makeDocument();
    const result = studioCaptions(doc, translation, RATE * 1.5, RATE / 2);
    expect(result).toMatchObject({ kind: 'ready', captions: { skipped: 2, cues: [
      { start: 0, end: RATE / 2, text: 'translated 1' },
      { start: RATE, end: RATE * 1.5, text: 'translated 2' },
    ] } });
    doc.cues[1].source.plain = 'revised';
    expect(studioCaptions(doc, translation, RATE * 2, 0)).toEqual({ kind: 'error', reason: 'translation' });
    expect(studioCaptions(doc, undefined, RATE * 2, RATE * 5)).toEqual({ kind: 'error', reason: 'timing' });
  });
  it('requires a fresh, single-use confirmation for the exact language, current captions, source and revision', async () => {
    const doc = makeDocument();
    const read = vi.fn(async () => doc);
    const bridge = new StudioReturn('video', read);
    const verify = vi.fn(async () => undefined);
    let captions: Captions | undefined = { name: 'old.srt', cues: [{ start: 0, end: RATE, text: 'old' }] };
    const write = vi.fn(async (next: Captions) => { captions = next; });
    const { invitation } = await bridge.prepare({ file: process.execPath, ordinal: 2, frames: RATE * 4, offset: 0, verify, current: () => captions, write });
    const request = { documentId, token: invitation.token, revision: 1 };
    expect(acceptTranscript.safeParse({ ...request, path: 'other.mkv' }).success).toBe(false);
    const review = await bridge.accept(request);
    if (review.kind !== 'review') throw new Error('expected review');
    expect(review.replaces).toBe(true);
    const confirm = { ...request, confirmation: review.confirmation };
    expect(await bridge.accept({ ...confirm, translation })).toMatchObject({ reason: 'revision' });
    captions = { ...captions, name: 'other.srt' };
    expect(await bridge.accept(confirm)).toMatchObject({ reason: 'revision' });
    doc.revision++;
    expect(await bridge.accept(request)).toMatchObject({ reason: 'revision' });
    doc.revision--; doc.origin.audioTrack!.ordinal = 1;
    expect(await bridge.accept(request)).toMatchObject({ reason: 'track' });
    doc.origin.audioTrack!.ordinal = 2;
    verify.mockRejectedValueOnce(new Error('source was changed'));
    expect(await bridge.accept(confirm)).toMatchObject({ reason: 'source' });
    expect(write).not.toHaveBeenCalled();
    const next = await bridge.accept({ ...request, translation });
    if (next.kind !== 'review') throw new Error('expected review');
    const action = { ...request, translation, confirmation: next.confirmation };
    expect(await bridge.accept(action)).toEqual({ kind: 'applied' });
    expect(await bridge.accept(action)).toMatchObject({ reason: 'revision' });
    expect(write).toHaveBeenCalledTimes(1);
    expect(captions.cues[1].text).toBe('translated 1');
  });
});
