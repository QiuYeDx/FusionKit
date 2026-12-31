import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { workspaceIdSchema, type Connection } from '../../../src/realtime-subtitles/contract';
import { REGIONS, type Region } from '../../../src/realtime-subtitles/pricing';

/** Encrypts with the system account's key (Electron's safeStorage). */
export interface KeyBox { available(): boolean; encrypt(text: string): Buffer; decrypt(data: Buffer): string }

const entrySchema = z.object({ workspaceId: workspaceIdSchema.catch(''), key: z.string().max(4000).nullable().catch(null) });
const fileSchema = z.object({ version: z.literal(1), regions: z.partialRecord(z.enum(REGIONS), entrySchema) });
interface Entry { workspaceId: string; /** Encrypted, base64. */ stored: string | null; plain: string | null; unreadable: boolean }

/**
 * The connection to the speech service (design §10): one key and workspace per region. The key is written only
 * encrypted; where the system cannot encrypt, it is kept until FusionKit quits. Pages learn whether there is one.
 */
export class ConnectionStore {
  readonly #entries = new Map<Region, Entry>();
  #writing: Promise<unknown> = Promise.resolve();
  constructor(private readonly file: string, private readonly box: KeyBox, private readonly log: (message: string, error?: unknown) => void = () => undefined) {}

  async load(): Promise<void> {
    let raw: string;
    try { raw = await readFile(this.file, 'utf8'); } catch { return; }
    let parsed;
    try { parsed = fileSchema.safeParse(JSON.parse(raw)); } catch { return; }
    if (!parsed.success) return;
    for (const region of REGIONS) {
      const entry = parsed.data.regions[region];
      if (entry) this.#entries.set(region, { workspaceId: entry.workspaceId, stored: entry.key, plain: null, unreadable: false });
    }
  }

  get canSave(): boolean { try { return this.box.available(); } catch { return false; } }

  list(): Connection[] {
    return REGIONS.map(region => {
      const entry = this.#entries.get(region);
      const key = entry?.unreadable ? 'unreadable' : entry?.stored ? 'saved' : entry?.plain ? 'session' : 'missing';
      return { region, workspaceId: entry?.workspaceId ?? '', key, hint: entry?.plain ? entry.plain.slice(-4) : '' };
    });
  }

  /** Decrypted when it is needed first: on macOS that may ask the user. */
  resolve(region: Region): { apiKey: string; workspaceId: string } | 'missing' | 'unreadable' {
    const entry = this.#entries.get(region);
    if (!entry || !entry.plain && !entry.stored) return 'missing';
    if (!entry.plain) {
      try { entry.plain = this.box.decrypt(Buffer.from(entry.stored!, 'base64')); entry.unreadable = false; }
      catch (error) { this.log('A saved key cannot be read.', error instanceof Error ? error.name : undefined); entry.unreadable = true; return 'unreadable'; }
    }
    return { apiKey: entry.plain, workspaceId: entry.workspaceId };
  }

  /** False when the key is kept in memory only. */
  async save(region: Region, workspaceId: string, apiKey: string | null): Promise<boolean> {
    const entry = this.#entries.get(region) ?? { workspaceId: '', stored: null, plain: null, unreadable: false };
    entry.workspaceId = workspaceId;
    if (apiKey !== null) {
      Object.assign(entry, { plain: apiKey, stored: null, unreadable: false });
      if (this.canSave) { try { entry.stored = this.box.encrypt(apiKey).toString('base64'); } catch (error) { this.log('The key could not be encrypted.', error instanceof Error ? error.name : undefined); } }
    }
    this.#entries.set(region, entry);
    await this.#write();
    return !entry.plain || entry.stored !== null;
  }
  async forget(region: Region): Promise<void> {
    const entry = this.#entries.get(region);
    if (entry) Object.assign(entry, { stored: null, plain: null, unreadable: false });
    await this.#write();
  }

  #write(): Promise<void> {
    const regions = Object.fromEntries([...this.#entries].map(([region, { workspaceId, stored }]) => [region, { workspaceId, key: stored }]));
    const next = this.#writing.then(async () => {
      const temporary = `${this.file}.tmp`;
      await mkdir(path.dirname(this.file), { recursive: true });
      try { await writeFile(temporary, JSON.stringify({ version: 1, regions }), { mode: 0o600 }); await rename(temporary, this.file); }
      catch (error) { await rm(temporary, { force: true }); throw error; }
    });
    this.#writing = next.catch(() => undefined);
    return next;
  }
}
