import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { captionsSchema, type Captions } from '../../../src/media-editing/timeline';
import { saveJson } from './files';

export const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const captionFields = { captions: captionsSchema.optional(), captionRef: digest.optional() };
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

/** Per-editor writer. An immutable caption revision is durable before its small draft points to it. */
export class DraftStore {
  readonly last: string;
  readonly #versions = new WeakMap<Captions, string>();
  readonly #saved = new Map<string, string>();
  #pointer?: string;
  #writes = Promise.resolve();

  constructor(readonly root: string) { this.last = path.join(root, 'last.json'); }
  get pending() { return this.#writes; }
  draft(key: string) { return path.join(this.root, digest.parse(key) + '.json'); }
  #body(key: string, version: string) { return path.join(this.root, digest.parse(key) + '.captions-' + digest.parse(version) + '.json'); }

  async captions(key: string, saved: { captions?: Captions; captionRef?: string }) {
    const version = saved.captionRef;
    if (!version) return saved.captions; // v1 drafts kept the text inline
    const data = await readFile(this.#body(key, version), 'utf8');
    if (hash(data) !== version) throw new Error('Caption revision changed');
    const captions = captionsSchema.parse(JSON.parse(data));
    this.#versions.set(captions, version);
    this.#saved.set(key, version);
    return captions;
  }

  #picture(key: string) { return path.join(this.root, digest.parse(key) + '.picture'); }
  /** What a list shows of a video, as a data URL. */
  async picture(key: string) { return readFile(this.#picture(key), 'utf8').catch(() => undefined); }
  async keepPicture(key: string, data: string) {
    await mkdir(this.root, { recursive: true });
    await saveJson(this.#picture(key), data);
  }

  /** Drops an edit and all that was kept with it. The media file is not touched. */
  forget(key: string) {
    const own = digest.parse(key) + '.';
    const pending = this.#writes.then(async () => {
      const last = await readFile(this.last, 'utf8').then(text => JSON.parse(text), () => null).catch(() => null);
      if (last && (last.key === key || last.fingerprint === key)) { await rm(this.last, { force: true }); this.#pointer = undefined; }
      for (const name of await readdir(this.root)) if (name.startsWith(own)) await rm(path.join(this.root, name), { force: true });
      this.#saved.delete(key);
    });
    this.#writes = pending.catch(() => undefined);
    return pending;
  }

  write(key: string, state: object, pointer: object, captions?: Captions) {
    const pending = this.#writes.then(async () => {
      await mkdir(this.root, { recursive: true });
      const previous = this.#saved.get(key);
      let captionRef: string | undefined;
      if (captions) {
        captionRef = this.#versions.get(captions);
        if (!captionRef || previous !== captionRef) {
          const payload = JSON.stringify(captions);
          captionRef = hash(payload);
          if (previous !== captionRef) await saveJson(this.#body(key, captionRef), payload);
          this.#versions.set(captions, captionRef);
        }
      }
      await saveJson(this.draft(key), JSON.stringify({ ...state, captionRef }));
      if (captionRef) this.#saved.set(key, captionRef);
      else this.#saved.delete(key);
      const next = JSON.stringify(pointer);
      if (this.#pointer !== next) {
        await saveJson(this.last, next);
        this.#pointer = next;
      }
      if (previous && previous !== captionRef) await rm(this.#body(key, previous), { force: true }).catch(() => undefined);
    });
    this.#writes = pending.catch(() => undefined);
    return pending;
  }
}
