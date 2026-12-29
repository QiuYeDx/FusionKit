import { describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import { folderHints } from '../../electron/main/media-converter/queue/folder-hints';
import { TrackPreview } from '../../electron/main/media-converter/track-preview';
import { trialRange } from '../../electron/main/media-converter/trial';
import { bulkTargets, queueSubset } from '../../src/media-converter/queue-view';
import type { ItemSummary, MediaInfo } from '../../src/media-converter/contract';

const row = (id: string, status: ItemSummary['state']['status'], folderHint = '') =>
  ({ id, displayName: id + '.mp4', folderHint, state: { status } } as ItemSummary);

describe('queue selection', () => {
  it('keeps totals independent of a search and limits all selected actions to visible candidates', () => {
    const items = [row('A', 'idle'), row('B', 'failed', 'Meetings'), row('C', 'running'), row('D', 'succeeded'), row('E', 'skipped')];
    const subset = queueSubset(items, 'attention', '  meet ', 'failed');
    expect(subset.counts).toEqual({ all: 5, pending: 1, attention: 2, active: 1, done: 1 });
    expect(subset.reasons.get('skipped')).toBe(1);
    const checked = new Set(items.map(i => i.id));
    const ready = new Set(['A']);
    expect(bulkTargets(subset.visible, checked, ready)).toMatchObject({ start: [], retry: [items[1]], cancel: [], remove: ['B'] });
    expect(bulkTargets(items, checked, ready)).toMatchObject({ start: ['A'], cancel: ['C'], remove: ['A', 'B', 'D', 'E'] });
  });
  it('shows a minimal unique suffix only for collisions', () => {
    const root = path.resolve('private');
    const hints = folderHints(['red/out/a.mp4', 'blue/out/A.mp4', 'third/a.mp4', 'blue/other.mp4'].map((file, n) =>
      ({ path: path.join(root, file), id: String(n) })));
    expect([...hints].sort()).toEqual([['0', 'red › out'], ['1', 'blue › out'], ['2', 'third']]);
    expect([...hints.values()].join('')).not.toContain(root);
  });
  it('labels files rather than tasks and avoids exposing extra ancestors for repeated inputs', () => {
    const same = path.resolve('private/team/one/output/take.wav');
    const other = path.resolve('private/team/two/output/take.wav');
    const tasks = ['user', 'agent-1', 'agent-2'].map(id => ({ id, path: same }));
    expect(folderHints(tasks).size).toBe(0);
    const labels = folderHints([...tasks, { id: 'other', path: other }]);
    for (const { id } of tasks) expect(labels.get(id)).toBe('one › output');
    expect(labels.get('other')).toBe('two › output');
    const deep = folderHints(['one', 'two'].map(id => ({ id, path: path.resolve(id, 'private/team/a/b/c/output/take.wav') })));
    expect([...deep.values()]).toEqual(['output #1', 'output #2']);
  });
  it('extrapolates only the unsampled duration', () => {
    expect(trialRange(2000, 6000, 6000)).toEqual({ low: 2000, high: 2000 });
    expect(trialRange(1000, 10000, 30000)).toEqual({ low: 2300, high: 3700 });
  });
});

describe('six-second track preview', () => {
  const source = { generation: 1, file: '/selected.mov',
    media: { audio: [{ index: 3 }], durationUs: 15_000_000, container: { demuxer: 'mov' } } as MediaInfo };
  it('uses absolute track index and a bounded, mono PCM buffer, refusing capture, unknown tracks and out-of-range seeks', async () => {
    let recording = true;
    const run = vi.fn().mockResolvedValue({ status: 'closed', exitCode: 0, stdout: Buffer.alloc(400000) });
    const previews = new TrackPreview({ run }, { previewInput: async () => source }, () => recording);
    await expect(previews.read('item', ['3', '1500'])).rejects.toThrow();
    recording = false;
    await expect(previews.read('item', ['1', '1500'])).rejects.toThrow();
    await expect(previews.read('item', ['3', '16000'])).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
    const preview = await previews.read('item', ['3', '1500']);
    expect(run.mock.calls[0][1].join(' ')).toContain('-ss 1.500 -f mov -protocol_whitelist file -i file:/selected.mov -map 0:3 -t 6');
    if (typeof preview === 'string') throw new Error('Must not return a file');
    expect(preview.size).toBe(44 + 6 * 24000 * 2);
  });
  it('drops the response if generation changes while decoding', async () => {
    const run = vi.fn().mockResolvedValue({ status: 'closed', exitCode: 0, stdout: Buffer.alloc(2400) });
    const previewInput = vi.fn().mockResolvedValueOnce(source).mockResolvedValue({ ...source, generation: 2 });
    await expect(new TrackPreview({ run }, { previewInput }, () => false).read('id', ['3', '0'])).rejects.toThrow();
  });
});
