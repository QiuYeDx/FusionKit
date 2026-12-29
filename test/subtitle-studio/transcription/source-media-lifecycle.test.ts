import path from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { afterEach, expect, it } from 'vitest';
import { LocalSubtitleCapabilityLeaseCoordinator, LocalSubtitleInputAuthorizationRegistry,
  LocalSubtitleOutputDirectoryAuthorizationRegistry } from '../../../electron/main/subtitle-studio/transcription/native/authorizations';
import { LocalSubtitleMediaNormalizer } from '../../../electron/main/subtitle-studio/transcription/native/media-normalizer';
import { localSubtitleFileIdentityForPath } from '../../../electron/main/subtitle-studio/transcription/native/filesystem-object-identity';
import { createLocalSubtitlePcm16WavHeader } from '../../../electron/main/subtitle-studio/transcription/native/pcm-window';
import { createRuntimeFixture } from './runtimeFixture';
import { touchSourceMetadata } from '../helpers/source-metadata';

const owner = { webContentsId: 91, ownerSessionId: 'source-metadata-test' };
const disposals: (() => Promise<void>)[] = [];
afterEach(async () => { for (const dispose of disposals.splice(0).reverse()) await dispose(); });

async function fixture(options: { mutateSnapshot?: boolean; mutateSource?: boolean; lateClose?: Promise<void>;
  availableBytes?: () => Promise<number>; onDecode?: (index: number) => Promise<void> } = {}) {
  const runtime = await createRuntimeFixture({ platform: process.platform === 'win32' ? 'win32' : 'darwin' });
  disposals.push(runtime.cleanup);
  const inputPath = path.join(runtime.tempRoot, '用户 视频.wav');
  const bytes = Buffer.from('original source bytes'); await writeFile(inputPath, bytes);
  const inputs = new LocalSubtitleInputAuthorizationRegistry();
  const input = await inputs.authorize(owner, inputPath, ['probe', 'transcribe', 'derive_source_output']);
  const decoded: Buffer[] = [];
  const normalizer = new LocalSubtitleMediaNormalizer({
    environment: runtime.environment, managedResourceRoot: path.join(runtime.tempRoot, 'managed'),
    inputAuthorizations: inputs, signatureVerifier: async () => true, availableBytes: options.availableBytes ?? (async () => Number.MAX_SAFE_INTEGER),
    processRunner: async request => {
      let stdout = Buffer.alloc(0);
      if (request.args.includes('-version')) {
        const tool = request.command === runtime.artifactPaths[runtime.manifest.artifacts.find(a => a.kind === 'ffmpeg')!.id] ? 'ffmpeg' : 'ffprobe';
        stdout = Buffer.from(`${tool} version ${runtime.manifest.artifacts.find(a => a.kind === tool)!.version}\n`);
      } else if (request.args.includes('-show_entries')) {
        const probedPath = request.args.at(-1)!;
        if (path.basename(probedPath) !== 'source.snapshot') touchSourceMetadata(inputPath);
        if (options.mutateSnapshot && path.basename(probedPath) === 'source.snapshot') touchSourceMetadata(probedPath);
        stdout = Buffer.from(JSON.stringify({ streams: [{ index: 0, codec_type: 'audio', codec_name: 'pcm_s16le', channels: 1,
          sample_rate: '16000', duration: '1.000', disposition: { default: 1 }, tags: {} }], format: { duration: '1.000' } }));
      } else if (request.args.includes('-progress')) {
        decoded.push(await readFile(request.args[request.args.indexOf('-i') + 1]));
        await options.onDecode?.(decoded.length);
        const pcm = Buffer.alloc(32_000, 0x2a);
        await writeFile(request.args.at(-1)!, Buffer.concat([createLocalSubtitlePcm16WavHeader(pcm.length), pcm]), { mode: 0o600 });
        if (options.mutateSource) await writeFile(inputPath, 'actually edited source');
        else touchSourceMetadata(inputPath);
        request.onStdoutChunk?.(Buffer.from('progress=end\n'));
      } else throw new Error('Unexpected process request');
      const pending = request.args.includes('-progress') && options.lateClose;
      return { status: pending ? 'close_unconfirmed' : 'closed', spawned: true, exitCode: pending ? null : 0,
        signalCode: null, stdout, stderr: Buffer.alloc(0), aborted: !!pending, timedOut: false,
        outputExceeded: false, closeConfirmed: pending || Promise.resolve() };
    },
  });
  disposals.push(() => normalizer.shutdown('app_quit'));
  const commit = async () => {
    const reservation = await new LocalSubtitleCapabilityLeaseCoordinator(inputs, new LocalSubtitleOutputDirectoryAuthorizationRegistry())
      .reserveBatch({ owner, batchId: 'batch-metadata', inputs: [{ fileToken: input.fileToken, taskId: 'task-metadata' }] });
    reservation.commit();
  };
  return { inputPath, inputs, input, normalizer, commit, bytes, decoded };
}

it('holds an aborted ASMR normalization through a late child exit and private session cleanup', async () => {
  const controller = new AbortController();
  let close!: () => void, started!: () => void;
  const lateClose = new Promise<void>(resolve => { close = resolve; });
  const pending = new Promise<void>(resolve => { started = resolve; });
  const f = await fixture({ lateClose, onDecode: async () => { controller.abort(); } });
  await f.commit();
  let finished = false;
  const result = f.normalizer.normalizeTask({ owner, fileToken: f.input.fileToken, taskId: 'task-metadata',
    taskGeneration: 1, signal: controller.signal, joinPendingCleanup: true, onStage: phase => { if (phase === 'cleanup') started(); } })
    .then(() => 'unexpected', error => error.code).finally(() => { finished = true; });
  try {
    await Promise.race([pending, result]);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(finished).toBe(false);
  } finally { close(); }
  expect(await result).toBe('aborted');
  await expect(f.normalizer.verifyRuntime({ owner })).resolves.toHaveProperty('runtimeGeneration');
});

it('allows only branded foreground windows through during a second native decode', async () => {
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const decoding = new Promise<void>(resolve => { started = resolve; });
  const f = await fixture({ onDecode: async index => { if (index === 2) { started(); await gate; } } });
  await f.commit();
  const phases: string[] = [], sizes: number[] = [];
  const pcm = await f.normalizer.normalizeTask({ owner, taskId: 'task-metadata', taskGeneration: 1, fileToken: f.input.fileToken,
    onStage: phase => phases.push(phase), onTemporaryBytes: bytes => sizes.push(bytes) });
  expect(phases).toEqual(['copy', 'probe', 'decode', 'verifyPcm']);
  expect(sizes).toEqual([f.bytes.length, f.bytes.length + 32_044, 32_044]);
  expect(await f.normalizer.readTimingSamples(pcm, 0, 2)).toEqual(new Int16Array([0x2a2a, 0x2a2a]));
  const file = path.join(path.dirname(f.inputPath), 'second.wav');
  await writeFile(file, 'the second recording');
  const next = await f.inputs.authorize(owner, file, ['probe', 'transcribe', 'derive_source_output']);
  const lease = await new LocalSubtitleCapabilityLeaseCoordinator(f.inputs, new LocalSubtitleOutputDirectoryAuthorizationRegistry())
    .reserveBatch({ owner, batchId: 'next-batch', inputs: [{ fileToken: next.fileToken, taskId: 'second' }] });
  lease.commit();
  expect(await f.normalizer.allowAsmrLookahead(owner, 'other-task', next.byteSize, 1000)).toBe(false);
  expect(await f.normalizer.allowAsmrLookahead({ ...owner, ownerSessionId: 'another' }, pcm.taskId, next.byteSize, 1000)).toBe(false);
  expect(await f.normalizer.allowAsmrLookahead(owner, pcm.taskId, next.byteSize, 1000)).toBe(true);
  const background = f.normalizer.normalizeTask({ owner, fileToken: next.fileToken, taskId: 'second', taskGeneration: 1 });
  const descriptor = { windowKey: 'clip', rootWindowKey: 'clip', rootPlanId: 'plan', retryDepth: 0,
    startFrame: 0, coreStartFrame: 0, endFrame: 16000, coreEndFrame: 16000, startMs: 0, coreStartMs: 0, endMs: 1000, coreEndMs: 1000 };
  let draftFinished = false;
  const timeout = setTimeout(release, 3000);
  try {
    await Promise.race([decoding, background.then(() => { throw new Error('Decode was not held'); })]);
    const draft = f.normalizer.verifyRuntime({ owner }).then(() => { draftFinished = true; });
    const window = await f.normalizer.materializeWindow({ normalized: pcm, descriptor });
    await expect(f.normalizer.resolveWindow(window, { taskId: 'second', taskGeneration: 1, descriptor }))
      .rejects.toMatchObject({ code: 'invalid_configuration' });
    expect((await f.normalizer.resolveWindow(window, { taskId: pcm.taskId, taskGeneration: 1, descriptor })).byteSize)
      .toBe(window.byteSize);
    await f.normalizer.disposeWindow(window);
    expect(draftFinished).toBe(false);
    release();
    const other = await background;
    await draft;
    expect(draftFinished).toBe(true);
    await f.normalizer.disposeNormalized(other);
    await f.normalizer.disposeNormalized(pcm);
  } finally { clearTimeout(timeout); release(); await background.catch(() => undefined); }
});

it('checks the whole copy and bounded PCM on top of the existing file before enabling overlap', async () => {
  let available = Number.MAX_SAFE_INTEGER;
  const f = await fixture({ availableBytes: async () => available });
  await f.commit();
  const pcm = await f.normalizer.normalizeTask({ owner, taskId: 'task-metadata', taskGeneration: 1, fileToken: f.input.fileToken });
  const size = 128 * 1024 ** 2;
  available = 800 * 1024 ** 2;
  await expect(f.normalizer.allowAsmrLookahead(owner, pcm.taskId, size, 3_600_000)).rejects.toMatchObject({ code: 'insufficient_disk' });
  expect(await f.normalizer.allowAsmrLookahead(owner, pcm.taskId, size, 1000)).toBe(true);
  await f.normalizer.disposeNormalized(pcm);
  expect(await f.normalizer.allowAsmrLookahead(owner, pcm.taskId, size, 1000)).toBe(false);
});

it('keeps a selected audio stream and private copy valid when source metadata changes before and during normalization', async () => {
  const f = await fixture();
  touchSourceMetadata(f.inputPath);
  const probe = await f.normalizer.probeDraft({ owner, fileToken: f.input.fileToken });
  touchSourceMetadata(f.inputPath);
  // A fresh observation and the stored probe describe the same source despite ctime drift.
  f.normalizer.bindTaskMediaSelection({ owner, fileToken: f.input.fileToken, taskId: 'task-metadata',
    audioStreamId: probe.autoSelectedStreamId!, inputIdentity: await localSubtitleFileIdentityForPath(f.inputPath),
    runtimeGeneration: (await f.normalizer.verifyRuntime({ owner })).runtimeGeneration });
  await f.commit();
  let changedDuringCopy = false;
  const result = await f.normalizer.normalizeTask({ owner, fileToken: f.input.fileToken, taskId: 'task-metadata', taskGeneration: 1,
    audioStreamId: probe.autoSelectedStreamId!, onProgress: value => {
      if (!changedDuringCopy && value > 0) { changedDuringCopy = true; touchSourceMetadata(f.inputPath); }
    } });
  expect(changedDuringCopy).toBe(true);
  expect(result.totalFrames).toBe(16_000);
  expect(f.decoded).toEqual([f.bytes]);
  await expect(f.inputs.resolveTaskSourceOutputDirectory(owner, 'task-metadata', f.input.fileToken)).resolves.toBeDefined();
});

it.each(['snapshot', 'source'] as const)('still rejects changes to %s integrity during normalization', async kind => {
  const f = await fixture({ mutateSnapshot: kind === 'snapshot', mutateSource: kind === 'source' });
  await f.commit();
  await expect(f.normalizer.normalizeTask({ owner, fileToken: f.input.fileToken, taskId: 'task-metadata', taskGeneration: 1 }))
    .rejects.toMatchObject({ code: 'media_changed' });
});
