import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { expect as uiExpect } from 'playwright/test';
import { createTestRun } from '../support/testRun';
import { MEDIA_TOOLS_HOST, dropFiles, launchMediaApp, makeMedia, setAppearance, stubDialogs } from '../media-converter/helpers/media-ui';

const enabled = MEDIA_TOOLS_HOST && process.env.FUSIONKIT_MEDIA_ACCEPTANCE === '1';

it.runIf(enabled)('protects a short quiet response, loops a selection, and exports exactly the heard fade', async () => {
  const run = await createTestRun(path.resolve('test-results/audio-editor'), 'soft-');
  // Two long quiet intervals, the first with a 400 ms response well below the -52 dB detection threshold.
  const file = await makeMedia(run, 'quiet.wav', ['-f', 'lavfi', '-i',
    "aevalsrc='0.4*sin(2*PI*300*t)*(lt(t,4)+between(t,6,10)+gte(t,13))+0.0015*sin(2*PI*600*t)*between(t,4.8,5.2)':s=48000:d=16",
    '-c:a', 'pcm_s16le']);
  const sub = path.join(run, 'response.srt');
  await writeFile(sub, '1\n00:00:04,800 --> 00:00:05,200\nVery soft reply\n');
  const media = await launchMediaApp({ run, size: { width: 1080, height: 786 } });
  const { app, page } = media;
  const id = (key: string) => page.getByTestId(key);
  try {
    await setAppearance(page, { theme: 'light', language: 'zh', route: '/tools/media/editor' });
    await dropFiles(page, '[data-testid=editor-picker]', [file]);
    await id('pause-find').click();
    await uiExpect(id('pause-row')).toHaveCount(2);
    await id('pause-strategy').click();
    await page.getByRole('option', { name: '轻声保守' }).click();
    await uiExpect(id('pause-apply')).toBeDisabled();
    const checks = id('pause-row').getByRole('checkbox');
    await uiExpect(checks.nth(0)).not.toBeChecked();
    await uiExpect(checks.nth(1)).not.toBeChecked();
    await stubDialogs(app, { files: [sub] });
    await id('caption-open').click();
    await uiExpect(id('caption-row')).toContainText('Very soft reply');
    await uiExpect(id('pause-row').first()).toContainText('受保护');
    await uiExpect(checks.first()).not.toBeChecked();
    await uiExpect(checks.last()).toBeChecked();
    await id('pause-listen-through').click();
    await id('pause-skip').click();
    await uiExpect(id('pause-apply')).toBeDisabled();
    await checks.last().click();
    await id('pause-apply').click();
    await uiExpect(id('pause-row')).toHaveCount(1);
    await uiExpect(id('pause-row')).toContainText('受保护');
    await uiExpect(id('pause-apply')).toBeDisabled();
    const reply = await page.evaluate(async () => {
      const api = window.audioEditor!, p = await api.resume();
      if (!p || p === 'missing') throw new Error('Missing audio');
      const data = await api.preview({ id: p.id, track: p.track!, edit: p.edit!, start: 48_000 * 5, end: 48_000 * 5 + 4800 });
      if (typeof data === 'string') throw new Error(data);
      const samples = new Int16Array(data.buffer, data.byteOffset, data.length / 2);
      return samples.reduce((n, value, i) => n + Number(i > 0 && value > 0 && samples[i - 1] <= 0), 0);
    });
    expect(Math.abs(reply - 60)).toBeLessThanOrEqual(1);
    await id('editor-undo').click();
    await uiExpect(id('editor-duration')).toHaveText('00:16.000');
    await id('pause-close').click();
    for (const [field, text] of [['editor-start', '1'], ['editor-end', '1.5']]) {
      await id(field).fill(text);
      await id(field).press('Enter');
    }
    await id('editor-fine').click();
    await id('editor-selection-fade').click();
    await page.getByRole('option', { name: '50 ms', exact: true }).click();
    await id('editor-loop').click();
    await id('editor-preview').click();
    await uiExpect(id('editor-play')).toHaveAttribute('data-mode', 'selection');
    await page.waitForTimeout(1700); // More than three passes.
    await uiExpect(id('editor-play')).toHaveAttribute('data-mode', 'selection');
    await id('editor-play').click();
    await id('editor-scope').click();
    await page.getByRole('option').nth(1).click();
    await id('export-name').fill('half-second');
    await id('editor-export').click();
    await uiExpect(id('editor-output')).toContainText('half-second.wav', { timeout: 20_000 });
    const saved = (await readFile(path.join(path.dirname(file), 'half-second.wav'))).subarray(44);
    expect(saved.length).toBe(48_000);
    const preview = await page.evaluate(async () => {
      const api = window.audioEditor!, p = await api.resume();
      if (!p || p === 'missing') throw new Error('Missing selection');
      const data = await api.preview({ id: p.id, track: p.track!, edit: p.edit!, ...p.edit!.selection, selectionEdges: true });
      if (typeof data === 'string') throw new Error(data);
      return Array.from(data);
    });
    expect(saved.equals(Buffer.from(preview))).toBe(true);
    const peak = (start: number) => {
      let max = 0;
      for (let i = start; i < start + 480; i += 2) max = Math.max(max, Math.abs(saved.readInt16LE(i)));
      return max;
    };
    expect(peak(0)).toBeLessThan(1500);
    expect(peak(saved.length / 2)).toBeGreaterThan(12_000);
    expect(peak(saved.length - 480)).toBeLessThan(1500);
    await id('editor-clear').click();
    await uiExpect(id('editor-export')).toBeDisabled();
    expect(media.errors).toEqual([]);
  } catch (error) {
    await page.screenshot({ path: path.join(run, 'failure.png'), scale: 'css' }).catch(() => undefined);
    throw error;
  } finally { await media.close(); }
}, 120_000);
