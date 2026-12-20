import type { BigIntStats } from 'node:fs';
import { link, lstat, mkdir, open, rm, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { CAPTURE_SAMPLE_RATE, type Role } from '../../../src/audio-recorder/contract';
import { numberedName } from '../media-converter/engine/output';
import { assetDirectory, assetPath } from './dual';
import { FinalizeError, recordingExtension, partialFileName } from './finalize';
import { recordingIdentity } from './ownership';
import type { Journal, SessionStore } from './store';
import { WAV_HEADER_BYTES } from './wav';

type Delivery = NonNullable<Journal['delivery']>;
const target = (j: Journal, d: Pick<Delivery, 'index' | 'directory'>) =>
  path.join(d.directory, numberedName(j.baseName, recordingExtension(j.format), d.index));
const exists = (file: string) => lstat(file).then(() => true, error => {
  if (error.code !== 'ENOENT') throw error;
  return false;
});

async function folderKey(folder: string) {
  const stat = await lstat(folder, { bigint: true });
  if (!stat.isDirectory() || !stat.ino) throw new Error('Invalid track directory');
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
}

const manifest = (mix: string) => path.join(assetDirectory(mix), 'tracks.json');
const rolesOf = (journal: Journal) => journal.mix?.keepTracks ? journal.tracks ?? [] : [];

// Never recursively remove a public directory. Only undo files recorded by this attempt.
async function rollback(j: Journal, d: Delivery) {
  const mix = target(j, d);
  const folder = assetDirectory(mix);
  if (await folderKey(folder).catch(() => null) !== d.folder) return;
  if (d.copying) {
    const file = destination(mix, d.copying.part);
    const key = await lstat(file, { bigint: true }).then(fileKey).catch(() => null);
    if (key === d.copying.key) await rm(file, { force: true });
  }
  for (const role of ['manifest', 'system', 'input'] as const) {
    const file = role === 'manifest' ? manifest(mix) : assetPath(mix, role);
    if (d[role] && await recordingIdentity(file, true).catch(() => null) === d[role]) await rm(file, { force: true });
  }
  await rmdir(folder).catch(() => undefined);
}

function fileKey(stat: BigIntStats) {
  if (!stat.isFile() || !stat.ino) throw new Error('Invalid recording file');
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
}

function destination(mix: string, part: 'mix' | 'manifest' | Role) {
  return part === 'mix' ? mix : part === 'manifest' ? manifest(mix) : assetPath(mix, part);
}

// Checkpoint the exclusively created file before copying. On a volume without hard links,
// a crash can leave a complete mix between the last write and the next journal update.
async function copyOwned(store: SessionStore, j: Journal, mix: string, part: 'mix' | 'manifest' | Role,
  source: string | Buffer, signal: AbortSignal) {
  const d = j.delivery!;
  const file = destination(mix, part);
  const size = typeof source === 'string' ? (await lstat(source)).size : source.length;
  if ((part === 'system' || part === 'input') && size !== WAV_HEADER_BYTES + j.trackFrames![part] * 4)
    throw new Error('Incomplete track');
  const content = part === 'mix' && typeof source === 'string' ? await recordingIdentity(source, false, 'content') : undefined;
  if (await folderKey(assetDirectory(mix)) !== d.folder) throw new Error('Track directory changed');
  const out = await open(file, 'wx');
  try {
    const key = fileKey(await out.stat({ bigint: true }));
    d.copying = { part, key, size, content };
    await store.write(j);
    if (typeof source === 'string') {
      const input = await open(source, 'r');
      try {
        const buffer = Buffer.allocUnsafe(Math.min(size, 1024 * 1024));
        for (let offset = 0; offset < size;) {
          signal.throwIfAborted();
          const { bytesRead } = await input.read(buffer, 0, Math.min(size - offset, buffer.length), offset);
          if (!bytesRead) throw new Error('Short source');
          await out.writeFile(buffer.subarray(0, bytesRead));
          offset += bytesRead;
        }
      } finally { await input.close(); }
    } else await out.writeFile(source);
    if ((await out.stat()).size !== size || fileKey(await lstat(file, { bigint: true })) !== key) throw new Error('Incomplete copy');
  } finally { await out.close(); }
  if (part === 'mix') {
    if (await recordingIdentity(file, false, 'content') !== content) throw new Error('Invalid copied mix');
    d.copied = await recordingIdentity(file, false, 'link');
  } else d[part] = await recordingIdentity(file, true);
  delete d.copying;
}

async function verifyTracks(j: Journal, d: Delivery, mix: string) {
  if (await folderKey(assetDirectory(mix)) !== d.folder || await recordingIdentity(manifest(mix), true) !== d.manifest)
    throw new Error('Track manifest changed');
  for (const role of rolesOf(j)) {
    if (await recordingIdentity(assetPath(mix, role), true) !== d[role]) throw new Error('Published track changed');
  }
}

/** The mix is the last public file. Checkpoint its expected identity before linking it. */
export async function deliver(store: SessionStore, j: Journal, partial: string, signal: AbortSignal) {
  for (let index = 0; index < 1000; index++) {
    signal.throwIfAborted();
    const directory = j.outputDirectory;
    const mix = target(j, { index, directory });
    const folder = assetDirectory(mix);
    if (await exists(mix) || await exists(folder)) continue;
    try { await mkdir(folder); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
    const d: Delivery = { directory, index, folder: await folderKey(folder) };
    j.delivery = d;
    let committed = false;
    try {
      await store.write(j);
      for (const role of rolesOf(j)) {
        signal.throwIfAborted();
        await copyOwned(store, j, mix, role, path.join(store.directory(j.id), role + '.wav'), signal);
        await store.write(j);
      }
      const metadata = { version: 1, sampleRate: CAPTURE_SAMPLE_RATE, channels: 2,
        tracks: rolesOf(j), mix: j.mix, frames: j.trackFrames, gaps: j.gaps, pauses: j.pauses };
      await copyOwned(store, j, mix, 'manifest', Buffer.from(JSON.stringify(metadata, null, 2)), signal);
      d.prepared = await recordingIdentity(partial, false, 'link');
      await store.write(j);
      await verifyTracks(j, d, mix);
      signal.throwIfAborted();
      try { await link(partial, mix); }
      catch (error) {
        if (!['EPERM', 'EXDEV', 'ENOTSUP', 'ENOSYS', 'EINVAL'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        await copyOwned(store, j, mix, 'mix', partial, signal);
        committed = true;
        await store.write(j);
      }
      committed = true;
      await unlink(partial);
      return mix;
    } catch (error) {
      if (committed) throw error;
      await rollback(j, d);
      delete j.delivery;
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new FinalizeError('publish_failed', 'No free recording group name');
}

/** A crash can occur between publishing the mix and replacing the final journal. */
export async function resumeDelivery(j: Journal, now: number): Promise<Journal | null> {
  const d = j.delivery;
  if (!d) return null;
  const mix = target(j, d);
  if (d.copying?.part === 'mix' && await exists(mix)) {
    const stat = await lstat(mix, { bigint: true });
    if (fileKey(stat) !== d.copying.key) throw new Error('Replaced copy');
    if (stat.size < BigInt(d.copying.size)) {
      await rollback(j, d);
      delete j.delivery;
      return null;
    }
    if (await recordingIdentity(mix, false, 'content') !== d.copying.content) throw new Error('Copy content changed');
    d.copied = await recordingIdentity(mix, false, 'link');
    delete d.copying;
  }
  if (!d.prepared || !await exists(mix)) {
    await rollback(j, d);
    delete j.delivery;
    return null;
  }
  if (await recordingIdentity(mix, false, 'link') !== (d.copied ?? d.prepared)) throw new Error('Recording changed during delivery');
  await verifyTracks(j, d, mix);
  const partial = path.join(d.directory, partialFileName(j.id));
  if (await recordingIdentity(partial, false, 'link').catch(() => null) === d.prepared) await unlink(partial);
  return { ...j, delivery: undefined, outputDirectory: d.directory, state: 'published', publishedPath: mix,
    savedAt: now, sizeBytes: (await lstat(mix)).size, cleanupPending: true, failure: null, tracks: rolesOf(j),
    identities: { system: d.system, input: d.input, mix: await recordingIdentity(mix) } };
}
