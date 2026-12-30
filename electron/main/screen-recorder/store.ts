import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { screenErrorCodeSchema } from '../../../src/screen-recorder/contract';

/**
 * One folder per recording under `<userData>/screen-recorder/sessions/<id>/`: `capture.mp4` (or `.webm`), which
 * grows while recording, and `journal.json`. A saved recording keeps only its journal: that is the list.
 */
export const journalSchema = z.object({
  version: z.literal(1),
  id: z.string().regex(/^[A-Za-z0-9-]{1,80}$/),
  state: z.enum(['recording', 'saving', 'failed', 'interrupted', 'published']),
  createdAt: z.number().int().nonnegative(),
  savedAt: z.number().int().nonnegative().optional(),
  container: z.enum(['mp4', 'webm']),
  audio: z.enum(['aac', 'opus']).nullable(),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  sourceName: z.string().max(300),
  baseName: z.string().min(1).max(200).regex(/^[^\\/]+$/),
  outputDirectory: z.string().min(1).max(32_767),
  publishedPath: z.string().max(32_767).nullable(),
  /** Proves that the file is still the one this tool saved before it is moved to the trash. */
  identity: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  sizeBytes: z.number().int().nonnegative().nullable(),
  failure: screenErrorCodeSchema.nullable(),
  warning: screenErrorCodeSchema.nullable(),
}).strict();
export type ScreenJournal = z.infer<typeof journalSchema>;

const ID = /^[A-Za-z0-9-]{1,80}$/;

export class ScreenStore {
  readonly #root: string;
  /** One after another: two writes at once would take each other's temporary file. */
  #writes: Promise<unknown> = Promise.resolve();

  constructor(root: string) { this.#root = root; }

  directory(id: string): string {
    if (!ID.test(id)) throw new TypeError('The recording id is invalid.');
    return path.join(this.#root, id);
  }
  capture(journal: Pick<ScreenJournal, 'id' | 'container'>): string { return path.join(this.directory(journal.id), 'capture.' + journal.container); }

  /** A small picture for the list; it goes with the record. */
  poster(id: string): string { return path.join(this.directory(id), 'poster.jpg'); }

  async create(journal: ScreenJournal): Promise<void> {
    await mkdir(this.#root, { recursive: true });
    await mkdir(this.directory(journal.id));
    await this.write(journal);
  }

  write(journal: ScreenJournal): Promise<void> {
    const written = this.#writes.then(async () => {
      const target = path.join(this.directory(journal.id), 'journal.json');
      await writeFile(target + '.tmp', JSON.stringify(journal), 'utf8');
      await rename(target + '.tmp', target);
    });
    this.#writes = written.catch(() => undefined);
    return written;
  }

  /** The journal, or null when it is missing or damaged. */
  async read(id: string): Promise<ScreenJournal | null> {
    const target = path.join(this.directory(id), 'journal.json');
    for (const file of [target, target + '.tmp']) {
      try {
        const parsed = journalSchema.safeParse(JSON.parse(await readFile(file, 'utf8')));
        if (parsed.success && parsed.data.id === id) return parsed.data;
      } catch (error) {
        if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    return null;
  }

  async list(): Promise<string[]> {
    const entries = await readdir(this.#root, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    return entries.filter(entry => entry.isDirectory() && ID.test(entry.name)).map(entry => entry.name);
  }

  /** The captured file and its size, whichever container it has; null when nothing was written. */
  async captured(id: string): Promise<{ container: 'mp4' | 'webm'; bytes: number; modified: number } | null> {
    for (const container of ['mp4', 'webm'] as const) {
      const info = await stat(this.capture({ id, container })).catch(() => null);
      if (info?.isFile() && info.size > 0) return { container, bytes: info.size, modified: Math.floor(info.mtimeMs) };
    }
    return null;
  }

  async removeCapture(journal: Pick<ScreenJournal, 'id' | 'container'>): Promise<void> { await rm(this.capture(journal), { force: true, maxRetries: 5, retryDelay: 200 }); }
  async remove(id: string): Promise<void> { await rm(this.directory(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
