import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { marksSchema, markLabelsSchema, mixSchema, gapSchema, roles, RECORDING_FORMATS, autoStopSchema, recorderErrorCodeSchema } from '../../../src/audio-recorder/contract';

/**
 * One folder per recording under `<userData>/audio-recorder/sessions/<id>/`: `audio.wav` (the spool)
 * and `journal.json` (metadata only, never audio; design D-4). A published recording keeps only its
 * journal, which is also the history the list shows.
 */

export const JOURNAL_STATES = ['recording', 'finalizing', 'failed', 'interrupted', 'published'] as const;

const identity = z.string().regex(/^[0-9a-f]{64}$/);
const recoveryPolicy = z.object({ version: z.literal(1), id: z.string(), mix: mixSchema }).strict();

export const journalSchema = z.object({
  version: z.literal(1),
  mix: mixSchema.optional(),
  needsMixChoice: z.boolean().optional(),
  /** Exclusive empty spools being prepared for the next volume, before a live handover. */
  reservedPart: z.literal(true).optional(),
  cleanupPending: z.boolean().optional(),
  delivery: z.object({
    index: z.number().int().min(0).max(999),
    directory: z.string().min(1).max(32767),
    folder: z.string().max(128),
    system: identity.optional(), input: identity.optional(), manifest: identity.optional(),
    prepared: identity.optional(), copied: identity.optional(),
    copying: z.object({ part: z.enum(['mix', 'system', 'input', 'manifest']), key: z.string().max(128),
      size: z.number().int().positive(), content: identity.optional() }).strict().optional(),
  }).strict().optional(),
  identities: z.object({ mix: identity.optional(), system: identity.optional(), input: identity.optional() }).strict().optional(),
  gaps: z.array(gapSchema).optional(),
  tracks: z.array(z.enum(roles)).optional(),
  marks: marksSchema.optional(),
  markLabels: markLabelsSchema.optional(),
  pauses: z.array(z.number().int().nonnegative()).optional(),
  trackFrames: z.object({ system: z.number(), input: z.number() }).optional(),
  inputLabel: z.string().max(256).optional(),
  id: z.string().regex(/^[A-Za-z0-9-]{1,80}$/),
  state: z.enum(JOURNAL_STATES),
  createdAt: z.number().int().nonnegative(),
  /** A recovered recording joins the saved history now, regardless of its original recording date. */
  savedAt: z.number().int().nonnegative().optional(),
  format: z.enum(RECORDING_FORMATS),
  bitrateKbps: z.number().int().positive(),
  sampleRate: z.number().int().positive(),
  channels: z.number().int().min(1).max(8),
  /** What the system reported for the captured stream; absent in journals of earlier builds and when it did not say. */
  sourceSampleRate: z.number().int().positive().nullable().optional(),
  sourceChannels: z.number().int().min(1).max(8).nullable().optional(),
  durationMs: z.number().int().nonnegative(),
  /** The name the file gets, without extension. */
  baseName: z.string().min(1).max(200).regex(/^[^\\/]+$/),
  /** Where it is published; only the main process ever sees this path. */
  outputDirectory: z.string().min(1).max(32_767),
  publishedPath: z.string().max(32_767).nullable(),
  sizeBytes: z.number().int().nonnegative().nullable(),
  failure: recorderErrorCodeSchema.nullable(),
  warning: recorderErrorCodeSchema.nullable(),
  /** Absent in journals of earlier builds. */
  autoStop: autoStopSchema.nullable().optional(),
}).strict();
export type Journal = z.infer<typeof journalSchema>;

const RM_OPTIONS = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 } as const;

export class SessionStore {
  readonly #root: string;
  #writes: Promise<void> = Promise.resolve();

  constructor(root: string) {
    this.#root = root;
  }

  get root(): string { return this.#root; }
  async reserve(id: string) { await mkdir(this.directory(id)); }
  directory(id: string): string { return path.join(this.#root, assertId(id)); }
  audioPath(id: string): string { return path.join(this.directory(id), 'audio.wav'); }
  journalPath(id: string): string { return path.join(this.directory(id), 'journal.json'); }

  async ensure(id: string): Promise<void> {
    await mkdir(this.directory(id), { recursive: true });
  }

  /** Independent of both journal generations. Written before opening either capture device. */
  async savePolicy(id: string, mix: NonNullable<Journal['mix']>) {
    const policy = recoveryPolicy.parse({ version: 1, id, mix });
    await writeFile(path.join(this.directory(id), 'policy.json'), JSON.stringify(policy), { flag: 'wx', flush: true });
  }

  async readPolicy(id: string) {
    const file = path.join(this.directory(id), 'policy.json');
    try {
      const result = recoveryPolicy.safeParse(JSON.parse(await readFile(file, 'utf8')));
      if (result.success && result.data.id === id) return result.data.mix;
    } catch (error) {
      if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return undefined;
  }

  /** Written whole to a temporary name and renamed, so a crash leaves the old journal or the new one. */
  /** Writes one after another: two at once would take each other's temporary file, and the recording would stop. */
  write(journal: Journal): Promise<void> {
    const written = this.#writes.then(() => this.#write(journal));
    this.#writes = written.catch(() => undefined);
    return written;
  }

  async #write(journal: Journal): Promise<void> {
    const target = this.journalPath(journal.id);
    const temporary = `${target}.tmp`;
    await writeFile(temporary, JSON.stringify(journal), 'utf8');
    await rename(temporary, target);
  }

  async read(id: string): Promise<Journal | null> {
    const target = this.journalPath(id);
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

  /** Read each journal independently so one inaccessible session cannot hide all the others. */
  async list(): Promise<string[]> {
    const entries = await readdir(this.#root, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    return entries.filter(entry => entry.isDirectory() && /^[A-Za-z0-9-]{1,80}$/.test(entry.name)).map(entry => entry.name);
  }

  async removeAudio(id: string): Promise<void> {
    await rm(this.audioPath(id), { force: true });
  }

  async remove(id: string): Promise<void> {
    await rm(this.directory(id), RM_OPTIONS);
  }
}

function assertId(id: string): string {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(id)) throw new TypeError('The recording id is invalid.');
  return id;
}
