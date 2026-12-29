import { cp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { _electron as electron } from 'playwright/test';
import { buildTranscriptionUiApp } from './helpers/transcription-ui-build';
import { desktopEnvironment } from '../support/desktopEnvironment';

// Opt-in only. Use the same ordered local recordings and model files for both schedules.
// The report holds counters and timings. Text and file names never leave the isolated app.
const { FUSIONKIT_ASMR_BENCH_FILES: files, FUSIONKIT_ASMR_UI_RESOURCES: resources } = process.env;
it.runIf(process.platform === 'win32' && files && resources && process.env.FUSIONKIT_ASMR_BENCHMARK === '1')(
  'compares serial and pipelined ASMR with identical CUDA input, subtitles and review ranges', async () => {
    const paths: unknown = JSON.parse(files!);
    if (!Array.isArray(paths) || paths.length < 2 || paths.length > 20
      || !paths.every(item => typeof item === 'string' && path.isAbsolute(item))) throw new Error('Provide 2–20 absolute file paths.');
    const fixture = await buildTranscriptionUiApp('actual-missing', { mediaRuntime: true });
    async function run(lookahead: boolean) {
      const env = desktopEnvironment({ FUSIONKIT_TEST_WINDOW: 'quiet', FUSIONKIT_ASMR_LOOKAHEAD: lookahead ? '1' : '0',
        FUSIONKIT_ASMR_BENCH_FILES: undefined, FUSIONKIT_ASMR_UI_RESOURCES: undefined });
      const app = await electron.launch({ args: [fixture.appRoot, '--user-data-dir=' + fixture.profile], cwd: fixture.appRoot, env });
      try {
        const page = await app.firstWindow();
        await page.waitForFunction(() => !!window.subtitleStudio && !document.querySelector('.app-loading-wrap, #app-loading-style'));
        return await page.evaluate(async paths => {
          const api = window.subtitleStudio;
          const picked = await api.authorizeTranscriptionPaths({ paths, filesOnly: true });
          if (!picked.ok || picked.value.items.length !== paths.length) throw new Error('Incomplete batch.');
          const selected = picked.value.items.map(item => {
            if (!item.ok) throw new Error(item.error);
            return { fileToken: item.media.fileToken, audioStreamId: item.probe.autoSelectedStreamId };
          });
          const start = performance.now();
          const batch = await api.enqueueTranscription({ files: selected, config: { mode: 'japanese_asmr',
            modelId: 'anime-whisper-q8_0', devicePreference: 'cuda', language: 'ja', taskMode: 'transcribe', vadEnabled: true,
            advanced: { beamSize: 5, temperature: 0, vadMinSilenceMs: 500, maxCueDurationMs: 7000, maxCueChars: 80, maxLineChars: 40 } } });
          if (!batch.ok) throw new Error(batch.error);
          const admissionMs = Math.round(performance.now() - start);
          while (performance.now() - start < 45 * 60_000) {
            const listed = await api.listTranscriptionTasks({});
            if (!listed.ok) throw new Error(listed.error);
            const tasks = batch.value.tasks.map(task => listed.value.find(current => current.taskId === task.taskId)!);
            if (tasks.some(task => !task || task.resolvedBackend !== 'cuda' || task.cleanupPending
              || ['failed', 'cancelled'].includes(task.status))) throw new Error('Invalid CUDA task lifecycle.');
            if (!tasks.every(task => task.status === 'completed' || task.status === 'no_content')) {
              await new Promise(resolve => setTimeout(resolve, 300));
              continue;
            }
            const metrics = tasks.map(task => {
              if (!task.asmrMetrics) throw new Error('Missing task measurements.');
              return task.asmrMetrics;
            });
            const fingerprints = [];
            for (const task of tasks) {
              const cues = [], ranges = [];
              if (task.documentId) {
                let count = 1;
                for (let offset = 0; offset < count;) {
                  const read = await api.readDocumentPage({ documentId: task.documentId, revision: 1, offset });
                  if (!read.ok || !read.value.cues.length) throw new Error('Missing document page.');
                  count = read.value.summary.cueCount;
                  for (const cue of read.value.cues) cues.push([cue.timing.startMs, cue.timing.endMs, cue.source.plain]);
                  offset += read.value.cues.length;
                }
              }
              for (const optional of [false, true]) {
                const expected = (optional ? task.asmrOptionalReviewCount : task.asmrReviewCount) ?? 0;
                for (let offset = 0; offset < expected;) {
                  const read = await api.listTranscriptionReview({ taskId: task.taskId, optional, offset, limit: 100 });
                  if (!read.ok || read.value.total !== expected || !read.value.ranges.length) throw new Error('Missing review range.');
                  for (const item of read.value.ranges) ranges.push([optional, item.startMs, item.endMs, item.reason]);
                  offset += read.value.ranges.length;
                }
              }
              const data = new TextEncoder().encode(JSON.stringify([task.status, task.asmrNoContent, cues, ranges]));
              fingerprints.push(Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data))).join('.'));
            }
            return { metrics, fingerprints, admissionMs, firstMs: admissionMs + metrics[0]!.elapsedMs,
              batchMs: admissionMs + Math.max(...metrics.map(item => item.elapsedMs)) };
          }
          throw new Error('ASMR benchmark timed out.');
        }, paths as string[]);
      } finally { await app.close(); }
    }
    try {
      for (const item of ['models/anime-whisper-q8_0', 'vad/whisper-vad-encdec-asmr-onnx', 'accelerators']) {
        await cp(path.join(resources!, item), path.join(fixture.profile, 'speech-resources', item), { recursive: true });
      }
      const runs: Array<Omit<Awaited<ReturnType<typeof run>>, 'fingerprints'> & { lookahead: boolean }> = [];
      let baseline: string[] | undefined;
      for (const lookahead of [false, true, true, false, false, true]) {
        const { fingerprints, ...result } = await run(lookahead);
        baseline ??= fingerprints;
        expect(fingerprints.every((value, i) => value === baseline![i]) && fingerprints.length === baseline.length).toBe(true);
        expect(result.metrics.some(file => file.preparedAhead && file.overlapMs > 0)).toBe(lookahead);
        runs.push({ lookahead, ...result });
      }
      const median = (on: boolean, key: 'batchMs' | 'firstMs') =>
        runs.filter(item => item.lookahead === on).map(item => item[key]).sort((a, b) => a - b)[1]!;
      const batchReduction = 1 - median(true, 'batchMs') / median(false, 'batchMs');
      const firstDelay = median(true, 'firstMs') / median(false, 'firstMs') - 1;
      await writeFile(path.join(fixture.artifacts, 'schedule.json'), JSON.stringify({ runs, batchReduction, firstDelay,
        meetsTargets: batchReduction >= 0.10 && firstDelay <= 0.05 }, null, 2));
    } finally { await fixture.cleanup(); }
  }, 6 * 50 * 60_000);
