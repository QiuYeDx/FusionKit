import path from 'node:path';
import { watch } from 'node:fs';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { fingerprint } from '../../electron/main/media-editing/files';
import { initialEdit, RATE } from '../../src/audio-editor/timeline';
import { createTestRun } from '../support/testRun';
import { MEDIA_TOOLS_HOST, launchMediaApp, lavfi, makeMedia, openRoute, setAppearance, settle } from '../media-converter/helpers/media-ui';
import { FIXTURE_H264 } from '../media-converter/helpers/real-runtime';

const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_TRIM_E2E === '1';
const route = '/tools/media/trimmer';

it.runIf(enabled)('migrates the old inline audio last.json without losing track choice, captions or cuts', async () => {
  const run = await createTestRun(path.resolve('test-results/media-round3'), 'audio-scale-');
  const directory = path.join(run, 'profile', 'audio-editor');
  const file = await makeMedia(run, 'track.wav', [...lavfi.tone({ seconds: 32 }), '-c:a','pcm_s16le']);
  const key = await fingerprint(file);
  const edit = { ...initialEdit(32 * RATE), parts: Array.from({ length: 32 }, (_, i) => ({ start: i * RATE, end: (i + 1) * RATE })) };
  const cues = Array.from({ length: 100000 }, (_, i) => ({ start: i * 15, end: i * 15 + 20, text: '音频测试 ' + i }));
  const last = path.join(directory, 'last.json');
  const draft = path.join(directory, key + '.json');
  await mkdir(directory, { recursive: true });
  await writeFile(last, JSON.stringify({ version:1, rate:RATE, path:file, fingerprint:key, track:0, edit, captions:{ name:'a.srt', cues } }));
  for (const first of [true, false]) {
    const media = await launchMediaApp({ run });
    try {
      const { page } = media;
      await openRoute(page, '/tools/media/editor');
      await page.getByTestId('caption-summary').waitFor({ timeout: 30000 });
      const loaded = await page.evaluate(async () => {
        const p = await window.audioEditor!.resume();
        if (!p || p === 'missing') return null;
        return { parts:p.edit?.parts.length, track:p.track, total:p.captions?.cues.length, text:p.captions?.cues.at(-1)?.text };
      });
      expect(loaded).toEqual({ parts:32, track:0, total:100000, text:'音频测试 99999' });
      if (first) {
        await expect.poll(async () => (await stat(last)).size).toBeLessThan(200);
        expect(JSON.parse(await readFile(last,'utf8'))).toEqual({ fingerprint:key });
        const state = JSON.parse(await readFile(draft,'utf8'));
        expect(state.captions).toBeUndefined();
        expect(state.captionRef).toBeTruthy();
      }
      expect(media.errors).toEqual([]);
    } finally { await media.close(); }
  }
}, 100000);

it.runIf(enabled)('migrates 100k inline cues, drags across 32 cuts, previews and restores without rewriting caption text', async () => {
  const run = await createTestRun(path.resolve('test-results/media-round3'), 'scale-');
  const directory = path.join(run, 'profile', 'video-trimmer');
  const file = await makeMedia(run, 'video.mp4', [...lavfi.video({ seconds: 32 }), '-c:v',FIXTURE_H264,'-b:v','400k','-g','50']);
  const key = await fingerprint(file);
  const parts = Array.from({ length: 32 }, (_, i) => ({ start: i * RATE, end: (i + 1) * RATE }));
  const cues = Array.from({ length: 100000 }, (_, i) => ({ start: i * 15, end: i * 15 + 20, text: '大工程测试 ' + i }));
  const pointer = { path: file, key };
  const draftPath = path.join(directory, key + '.json');
  await mkdir(directory, { recursive:true });
  await writeFile(path.join(directory, 'last.json'), JSON.stringify(pointer));
  await writeFile(draftPath, JSON.stringify({ version: 1, ...pointer, audio:null, edit: { ...initialEdit(32 * RATE), parts },
    captions: { name:'large.srt', cues } }));
  const first = await launchMediaApp({ run, size: { width: 1160, height: 940 } });
  let finalCursor = 0;
  try {
    const { page } = first;
    page.setDefaultTimeout(30000);
    await setAppearance(page, { theme:'light', language:'zh', route });
    await page.getByTestId('caption-summary').waitFor();
    await page.getByTestId('trim-scope').click();
    await page.getByRole('option').last().click();
    await expect.poll(async () => (await readdir(directory)).some(name => name.endsWith('.json') && name.includes('.captions-'))).toBe(true);
    const body = path.join(directory, (await readdir(directory)).find(name => name.includes('.captions-') && name.endsWith('.json'))!);
    const before = await stat(body, { bigint:true });
    const timeline = page.getByTestId('editor-timeline');
    await timeline.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid=editor-timeline]')!;
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width * 0.1, r.y + r.height / 2));
    });
    await settle(page);
    const rect = (await timeline.boundingBox())!;
    const writes = new Set<string>();
    const watcher = watch(directory, (_, name) => { if (name && /\.json\.[a-f0-9-]{36}$/.test(name)) writes.add(name); });
    try {
      const measure = async () => page.evaluate(() => {
        const target = window as unknown as { frameTimes: number[]; measuring: boolean };
        target.frameTimes = [];
        target.measuring = true;
        const tick = (time: number) => {
          target.frameTimes.push(time);
          if (target.measuring) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const summarize = async () => page.evaluate(() => {
        const target = window as unknown as { frameTimes: number[]; measuring: boolean };
        target.measuring = false;
        const values = target.frameTimes.slice(1).map((time, i) => time - target.frameTimes[i]).sort((a, b) => a - b);
        return { frames: values.length, p95Ms: values[Math.floor(values.length * 0.95)] };
      });
      await page.mouse.move(rect.x + rect.width * 0.1, rect.y + rect.height / 2);
      await measure();
      await page.mouse.down();
      await page.mouse.move(rect.x + rect.width * 0.6, rect.y + rect.height / 2, { steps: 60 });
      await page.mouse.up();
      const drag = await summarize();
      await expect.poll(async () => JSON.parse(await readFile(draftPath, 'utf8')).edit.selection.end).toBeGreaterThan(0);
      await page.waitForTimeout(200);
      const dragWrites = writes.size;
      const draft = JSON.parse(await readFile(draftPath, 'utf8'));
      expect(draft.captions).toBeUndefined();
      expect(draft.captionRef).toMatch(/^[a-f0-9]{64}$/);
      expect(draft.edit.selection.end).toBeGreaterThan(draft.edit.selection.start);
      expect(dragWrites).toBeGreaterThan(0);
      expect(dragWrites).toBeLessThan(15);
      await page.getByTestId('trim-play').click();
      await page.waitForFunction(() => (document.querySelector('video[data-testid=trim-video]') as HTMLVideoElement)?.currentTime > 0.1);
      await measure();
      await page.waitForTimeout(1250);
      const playing = await summarize();
      const previewWrites = writes.size - dragWrites;
      await page.getByTestId('trim-play').click();
      await page.waitForTimeout(350);
      finalCursor = JSON.parse(await readFile(draftPath, 'utf8')).edit.cursor;
      expect(finalCursor).toBeGreaterThan(draft.edit.cursor);
      const after = await stat(body, { bigint:true });
      expect(after.ino).toBe(before.ino);
      expect(after.mtimeNs).toBe(before.mtimeNs);
      expect(previewWrites).toBe(0);
      expect([...writes].some(name => name.includes('.captions-'))).toBe(false);
      console.log('large draft', { drag, playing, dragWrites, previewWrites, bodyWrites: 0, draftBytes: (await stat(draftPath)).size });
    } finally { watcher.close(); }
    expect(first.errors).toEqual([]);
  } finally { await first.close(); }

  const second = await launchMediaApp({ run });
  try {
    await openRoute(second.page, route);
    await second.page.getByTestId('caption-summary').waitFor({ timeout: 30000 });
    const restored = await second.page.evaluate(async () => {
      const p = await window.videoTrimmer!.resume();
      if (!p || p === 'missing') return null;
      return { count:p.captions?.cues.length, tail:p.captions?.cues.at(-1)?.text, cursor:p.edit.cursor, parts:p.edit.parts.length };
    });
    expect(restored).toEqual({ count:100000, tail:'大工程测试 99999', cursor:finalCursor, parts:32 });
    expect(second.errors).toEqual([]);
  } finally { await second.close(); }
}, 140000);
