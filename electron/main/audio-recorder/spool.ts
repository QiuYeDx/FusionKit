import { open, type FileHandle } from 'node:fs/promises';
import { dataBytesToMs, parseWavHeader, repairedDataBytes, wavHeader, WAV_HEADER_BYTES, type WavFormat } from './wav';

/**
 * Sets the header sizes of a spool whose writer was killed from the file's real length, and says what
 * is in it. Null when the file is missing or is not a spool of this recorder.
 */
export async function repairSpoolFile(filePath: string): Promise<{ format: WavFormat; dataBytes: number; durationMs: number } | null> {
  let handle: FileHandle;
  try { handle = await open(filePath, 'r+'); }
  catch { return null; }
  try {
    const head = Buffer.alloc(WAV_HEADER_BYTES);
    const { bytesRead } = await handle.read(head, 0, WAV_HEADER_BYTES, 0);
    const parsed = bytesRead === WAV_HEADER_BYTES ? parseWavHeader(head) : null;
    if (!parsed) return null;
    const format = { sampleRate: parsed.sampleRate, channels: parsed.channels };
    const dataBytes = repairedDataBytes(format, (await handle.stat()).size);
    if (dataBytes !== parsed.dataBytesInHeader) await handle.write(wavHeader(format, dataBytes), 0, WAV_HEADER_BYTES, 0);
    // A trailing partial sample frame is cut so the file is exactly what the header says.
    if ((await handle.stat()).size !== WAV_HEADER_BYTES + dataBytes) await handle.truncate(WAV_HEADER_BYTES + dataBytes);
    return { format, dataBytes, durationMs: dataBytesToMs(format, dataBytes) };
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * Writes the spool WAV while recording (design D-3). The header holds placeholder sizes first; it
 * is patched every few seconds and at close, so a killed process leaves a file whose sizes are at
 * most one patch interval behind (and `repairedDataBytes` fixes even that on recovery).
 * Writes are serialised in order; a failure is remembered and reported by `error`/`close`.
 */
export class Spool {
  readonly #handle: FileHandle;
  readonly #format: WavFormat;
  #chain: Promise<void> = Promise.resolve();
  #dataBytes = 0;
  #error: Error | null = null;
  #closed = false;

  private constructor(handle: FileHandle, format: WavFormat) {
    this.#handle = handle;
    this.#format = format;
  }

  /** Creates the file exclusively (never reuses an existing spool) and writes the placeholder header. */
  static async create(filePath: string, format: WavFormat): Promise<Spool> {
    const handle = await open(filePath, 'wx');
    const spool = new Spool(handle, format);
    try {
      await handle.write(wavHeader(format, 0), 0, WAV_HEADER_BYTES, 0);
    } catch (error) {
      await handle.close().catch(() => undefined);
      throw error;
    }
    return spool;
  }

  /** Bytes of audio accepted so far, including writes still queued. */
  get dataBytes(): number { return this.#dataBytes; }
  get error(): Error | null { return this.#error; }

  /** Queues `bytes` after everything before it. Returns false once the spool failed or was closed. */
  append(bytes: Buffer): boolean {
    if (this.#closed || this.#error || bytes.length === 0) return !this.#closed && !this.#error;
    const position = WAV_HEADER_BYTES + this.#dataBytes;
    this.#dataBytes += bytes.length;
    this.#queue(async () => { await this.#handle.write(bytes, 0, bytes.length, position); });
    return true;
  }

  /** Writes the sizes known so far into the header. */
  patchHeader(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    const dataBytes = this.#dataBytes;
    this.#queue(async () => { await this.#handle.write(wavHeader(this.#format, dataBytes), 0, WAV_HEADER_BYTES, 0); });
    return this.flush();
  }

  /** Resolves when everything queued so far is written; rejects with the first write error. */
  async flush(): Promise<void> {
    await this.#chain;
    if (this.#error) throw this.#error;
  }

  /** Patches the final header and closes; `keepBytes` cuts the audio after that many bytes first. Safe to call twice. */
  async close(keepBytes?: number): Promise<void> {
    if (this.#closed) return;
    try {
      if (keepBytes !== undefined && keepBytes < this.#dataBytes) {
        this.#dataBytes = keepBytes;
        this.#queue(async () => { await this.#handle.truncate(WAV_HEADER_BYTES + keepBytes); });
      }
      const dataBytes = this.#dataBytes;
      this.#queue(async () => { await this.#handle.write(wavHeader(this.#format, dataBytes), 0, WAV_HEADER_BYTES, 0); });
      await this.#chain;
    } finally {
      this.#closed = true;
      await this.#handle.close().catch(() => undefined);
    }
    if (this.#error) throw this.#error;
  }

  #queue(operation: () => Promise<void>) {
    this.#chain = this.#chain.then(async () => {
      if (this.#error) return;
      try { await operation(); }
      catch (error) { this.#error = error instanceof Error ? error : new Error('The spool write failed.'); }
    });
  }
}
