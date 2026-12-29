import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { editSchema, type Edit } from '../../../src/audio-editor/timeline';
import { MAX_AUDIO_VERSIONS, type AudioVersion } from '../../../src/audio-editor/contract';
import { captionsSchema, type Captions } from '../../../src/media-editing/timeline';
import { digest } from '../media-editing/drafts';
import { saveJson } from '../media-editing/files';

const hash = (body: string) => createHash('sha256').update(body).digest('hex');
export const versionName = z.string().trim().min(1).max(60).regex(/^[^\u0000-\u001f\u007f]+$/);
const entry = z.strictObject({
  id: z.string().uuid(), name: versionName, at: z.number().int().nonnegative(), key: digest,
  track: z.number().int().nonnegative(), edit: editSchema, text: digest.optional(),
});
type Entry = z.infer<typeof entry>;
const summarize = ({ id, name, at, text }: Entry): AudioVersion => ({ id, name, at, captions: !!text });

/** A snapshot never stores a media path. Its source fingerprint and selected track must both match. */
export class AudioVersions {
  #pending = Promise.resolve();
  private readonly root: string;
  constructor(draftsRoot: string) {
    // Forgetting a recent edit removes every draft companion named <fingerprint>.*.
    // An explicitly saved snapshot and its subtitle revision have a separate lifetime.
    this.root = path.join(draftsRoot, 'snapshots');
  }
  get pending() { return this.#pending; }
  #file(key: string, track: number) { return path.join(this.root, digest.parse(key) + '.versions-' + track + '.json'); }
  #text(key: string, track: number, version: string) { return path.join(this.root, digest.parse(key) + '.version-text-' + track + '-' + digest.parse(version) + '.json'); }
  async #read(key: string, track: number) {
    const body = await readFile(this.#file(key, track), 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '[]';
      throw error;
    });
    const versions = z.array(entry).max(MAX_AUDIO_VERSIONS).parse(JSON.parse(body));
    if (versions.some(v => v.key !== key || v.track !== track)) throw new Error('Wrong version source');
    return versions;
  }
  #serial<T>(operation: () => Promise<T>) {
    const pending = this.#pending.then(operation);
    this.#pending = pending.then(() => undefined, () => undefined);
    return pending;
  }
  list(key: string, track: number) {
    return this.#serial(async () => (await this.#read(key, track)).filter(v => v.track === track).map(summarize));
  }
  create(key: string, track: number, name: string, edit: Edit, captions?: Captions) {
    return this.#serial(async () => {
      const versions = await this.#read(key, track);
      if (versions.length >= MAX_AUDIO_VERSIONS) throw new Error('Snapshot limit');
      const body = captions && JSON.stringify(captions);
      const version = entry.parse({ id: randomUUID(), key, track, name, edit, at: Date.now(), text: body && hash(body) });
      await mkdir(this.root, { recursive: true });
      if (body && version.text) await saveJson(this.#text(key, track, version.text), body);
      await saveJson(this.#file(key, track), JSON.stringify([version, ...versions]));
      return summarize(version);
    });
  }
  read(key: string, track: number, id: string) {
    return this.#serial(async () => {
      const version = (await this.#read(key, track)).find(v => v.id === id && v.track === track);
      if (!version) throw new Error('Missing version');
      const text = version.text && await readFile(this.#text(key, track, version.text), 'utf8');
      if (version.text && (!text || hash(text) !== version.text)) throw new Error('Caption version changed');
      return { edit: version.edit, captions: text ? captionsSchema.parse(JSON.parse(text)) : undefined };
    });
  }
  remove(key: string, track: number, id: string) {
    return this.#serial(async () => {
      const versions = await this.#read(key, track);
      const target = versions.find(v => v.id === id && v.track === track);
      if (!target) throw new Error('Missing version');
      const next = versions.filter(v => v !== target);
      await saveJson(this.#file(key, track), JSON.stringify(next));
      if (target.text && !next.some(v => v.text === target.text)) await rm(this.#text(key, track, target.text), { force: true });
    });
  }
}
