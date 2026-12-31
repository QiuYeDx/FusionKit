import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { CueEvent, RealtimeSnapshot, RealtimeStatus } from '../../../src/realtime-subtitles/contract';
import { compareCues, unitsOf, type Cue } from '../../../src/realtime-subtitles/cues';
import { recordId, recordInfoSchema, toLines, transcriptSchema, type RecordInfo, type Transcript } from '../../../src/realtime-subtitles/transcript';
import type { Speaker } from '../../../src/realtime-subtitles/speakers';
import type { KeyBox } from './credentials';
import { RealtimeError } from './errors';

const HEADER_BYTES = 1024;
const MAX_BYTES = 32 * 1024 * 1024;
const absent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

/** Metadata is readable for the local index. Only the system account holds the key for the body.
 * No paths, models, request options or arbitrary data come from the renderer. */
export class TranscriptStore {
  constructor(private readonly root: string, private readonly box: KeyBox) {}

  async #folder(create = false) {
    if (create) await mkdir(this.root, { recursive: true, mode: 0o700 });
    const info = await lstat(this.root);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Invalid history folder');
  }
  #file(id: string) {
    if (!recordId.safeParse(id).success) throw new RealtimeError('invalid_request');
    return path.join(this.root, id + '.fktr');
  }
  async #existing(id: string) {
    const file = this.#file(id);
    await this.#folder();
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) throw new Error('Invalid history file');
    return file;
  }

  async save(record: Transcript) {
    const { info, lines } = transcriptSchema.parse(record);
    if (!this.box.available()) throw new Error('Secure storage unavailable');
    const json = JSON.stringify({ info, lines });
    if (Buffer.byteLength(json) > MAX_BYTES) throw new Error('Record too large');
    const header = Buffer.from(JSON.stringify(info) + '\n');
    const sealed = this.box.encrypt(json);
    if (header.length >= HEADER_BYTES || sealed.length + header.length > MAX_BYTES) throw new Error('Record too large');
    await this.#folder(true);
    const file = this.#file(info.id);
    const tmp = path.join(this.root, randomUUID() + '.tmp');
    await writeFile(tmp, Buffer.concat([header, sealed]), { flag: 'wx', mode: 0o600 }).catch(async error => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') await unlink(tmp).catch(() => undefined);
      throw error;
    });
    try { await rename(tmp, file); } catch (error) { await unlink(tmp).catch(() => undefined); throw error; }
  }
  async list() {
    const entries: RecordInfo[] = [];
    let unreadable = 0;
    try { await this.#folder(); } catch (error) { if (absent(error)) return { entries, unreadable }; throw error; }
    for (const name of await readdir(this.root)) {
      if (!name.endsWith('.fktr')) continue;
      const id = name.slice(0, -5);
      if (!recordId.safeParse(id).success) continue;
      try {
        const handle = await open(await this.#existing(id), 'r');
        try {
          const bytes = Buffer.alloc(HEADER_BYTES);
          await handle.read(bytes, 0, bytes.length, 0);
          const end = bytes.indexOf(10);
          if (end < 0) throw new Error('No header');
          const info = recordInfoSchema.parse(JSON.parse(bytes.toString('utf8', 0, end)));
          if (info.id !== id) throw new Error('Incorrect ID');
          entries.push(info);
        } finally { await handle.close(); }
      } catch { unreadable++; }
    }
    entries.sort((a, b) => b.updatedAt - a.updatedAt);
    return { entries, unreadable };
  }

  async read(id: string): Promise<Transcript> {
    const data = await readFile(await this.#existing(id));
    const start = data.indexOf(10) + 1;
    if (start < 1 || start >= HEADER_BYTES || !this.box.available()) throw new Error('Unreadable record');
    const record = transcriptSchema.parse(JSON.parse(this.box.decrypt(data.subarray(start))));
    if (record.info.id !== id) throw new Error('Incorrect ID');
    return record;
  }
  async delete(id: string) { await unlink(await this.#existing(id)); }
}

type Session = NonNullable<RealtimeStatus['session']>;
interface Recording {
  session: Session; id: string; cues: Map<string, Cue>; trimmed: number;
  autosave: boolean; dirty: boolean; deleting: boolean; updatedAt: number; state: RealtimeStatus['recording'];
}

/** Retain settled rows for a consented recording even when the live 5000-cue window advances.
 * Each write takes a bounded snapshot. At most one write can run, and changes during it stay dirty. */
export class SessionRecords {
  #current?: Recording;
  #timer?: ReturnType<typeof setTimeout>;
  #writing: Promise<void> = Promise.resolve();
  constructor(private readonly store: TranscriptStore, private readonly notify: () => void, private readonly maxCues = 100_000) {}

  get state() { return this.#current?.state ?? 'off'; }
  get currentId() { return this.#current?.id; }

  begin(session: Session) {
    this.#current = { session, id: randomUUID(), cues: new Map(), trimmed: 0,
      autosave: !!session.autoSave, dirty: false, deleting: false, updatedAt: 0, state: session.autoSave ? 'ready' : 'off' };
  }

  /** Export the complete session if we have permission to retain its older turns. */
  exportUnits(snapshot: RealtimeSnapshot) {
    const record = this.#current;
    if (!snapshot.status.trimmed || !record?.autosave || record.session.id !== snapshot.status.session?.id) {
      return unitsOf(snapshot.cues);
    }
    return unitsOf([...record.cues.values()].sort(compareCues));
  }

  /** Apply a rename to the rest of the record even after the live window has rolled forward. */
  renameSpeaker(speaker: Speaker) {
    const record = this.#current;
    if (!record?.autosave || record.deleting) return;
    let changed = false;
    for (const [id, cue] of record.cues) {
      if (cue.speaker?.id !== speaker.id || cue.speaker.name === speaker.name) continue;
      record.cues.set(id, { ...cue, speaker });
      changed = true;
    }
    if (changed) this.#schedule(record);
  }

  update(session: Session | null, event: CueEvent) {
    const record = this.#current;
    if (!session || !record?.autosave || record.deleting || record.session.id !== session.id) return;
    let changed = false;
    for (const cue of event.upsert) {
      if (cue.status === 'partial') continue;
      if (record.cues.size >= this.maxCues && !record.cues.has(cue.id)) {
        // Seal the last complete snapshot. Its eventual write receipt cannot dismiss the warning.
        record.dirty ||= changed;
        void this.flush();
        record.updatedAt++;
        record.cues.clear();
        record.state = 'failed';
        record.autosave = false;
        this.notify();
        return;
      }
      record.cues.set(cue.id, cue);
      changed = true;
    }
    if (changed) this.#schedule(record);
  }

  #schedule(record: Recording) {
    record.dirty = true;
    if (record.state === 'saved') { record.state = 'ready'; this.notify(); }
    this.#timer ??= setTimeout(() => { void this.flush(); }, 1800);
  }

  #write(record: Recording) {
    const cues = [...record.cues.values()].sort(compareCues);
    const lines = toLines(unitsOf(cues));
    if (!lines.length) throw new RealtimeError('nothing_to_export');
    const { language, target, startedAt } = record.session;
    const updatedAt = record.updatedAt = Math.max(Date.now(), record.updatedAt + 1);
    const info: RecordInfo = { version: 1, id: record.id, language, target, startedAt, updatedAt, count: lines.length, trimmed: record.trimmed };
    record.state = 'saving';
    this.notify();
    const persist = async () => {
      try {
        await this.store.save({ info, lines });
        if (record.updatedAt === updatedAt) record.state = record.dirty ? 'ready' : 'saved';
      } catch {
        if (record.updatedAt === updatedAt) record.state = 'failed';
      }
      if (this.#current === record && record.updatedAt === updatedAt) this.notify();
    };
    this.#writing = this.#writing.then(persist, persist);
    return this.#writing;
  }
  flush() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const record = this.#current;
    if (!record?.dirty) return this.#writing;
    record.dirty = false;
    return this.#write(record);
  }

  /** A manual save when automatic saving is off snapshots only what is visible now. */
  async save(snapshot: RealtimeSnapshot) {
    const record = this.#current;
    if (!record || snapshot.status.session?.id !== record.session.id) throw new RealtimeError('invalid_request');
    if (record.deleting) throw new RealtimeError('busy');
    if (!record.autosave) {
      // Never overwrite a longer manual snapshot with just the remaining live window.
      if ((snapshot.status.trimmed || record.session.autoSave) && record.updatedAt) record.id = randomUUID();
      record.cues = new Map(snapshot.cues.filter(c => c.status !== 'partial').map(c => [c.id, c]));
      record.trimmed = snapshot.status.trimmed;
    }
    if (!record.cues.size) throw new RealtimeError('nothing_to_export');
    record.dirty = true;
    await this.flush();
    if (!record.autosave) record.cues.clear();
    if (record.state === 'failed') throw new RealtimeError('save_failed');
    return { id: record.id };
  }

  /** Seal the previous recording synchronously before starting or clearing a session. */
  release() {
    const done = this.flush();
    this.#current = undefined;
    return done;
  }

  async delete(id: string, running: boolean) {
    const record = this.#current?.id === id ? this.#current : null;
    if (record && (record.deleting || running && record.autosave)) throw new RealtimeError('busy');
    // Mark it before the first await. A late translation may arrive during either disk operation.
    if (record) record.deleting = true;
    try {
      await this.flush();
      await this.store.delete(id);
      if (record) {
        record.autosave = false;
        record.cues.clear();
        record.state = 'off';
        if (record === this.#current) this.notify();
      }
    } finally { if (record) record.deleting = false; }
  }
}
