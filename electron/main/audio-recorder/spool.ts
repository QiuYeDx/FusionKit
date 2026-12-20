import { open, type FileHandle } from 'node:fs/promises';
import { dataBytesToMs, parseWavHeader, repairedDataBytes, wavHeader, WAV_HEADER_BYTES, type WavFormat } from './wav';

/** A short write is possible even without a rejected promise. Never leave a hole before the next block. */
async function writeAll(handle: FileHandle, bytes: Buffer, position: number) {
  for (let offset = 0; offset < bytes.length;) {
    const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset, position + offset);
    if (!bytesWritten) throw new Error('Recording write made no progress.');
    offset += bytesWritten;
  }
}

/**
 * Sets the header sizes of a spool whose writer was killed from the file's real length, and says what
 * is in it. Null means an invalid header. I/O errors propagate so the caller can retry.
 */
export async function repairSpoolFile(filePath: string): Promise<{ format: WavFormat; dataBytes: number; durationMs: number } | null> {
  const handle = await open(filePath, 'r+');
  try {
    const head = Buffer.alloc(WAV_HEADER_BYTES);
    for (let offset = 0; offset < head.length;) {
      const { bytesRead } = await handle.read(head, offset, head.length - offset, offset);
      if (!bytesRead) return null;
      offset += bytesRead;
    }
    const parsed = parseWavHeader(head);
    if (!parsed) return null;
    const format = { sampleRate: parsed.sampleRate, channels: parsed.channels };
    const { size } = await handle.stat();
    const dataBytes = repairedDataBytes(format, size);
    if (dataBytes !== parsed.dataBytesInHeader || head.readUInt32LE(4) !== dataBytes + 36) {
      await writeAll(handle, wavHeader(format, dataBytes), 0);
    }
    // A trailing partial sample frame is cut so the file is exactly what the header says.
    if (size !== WAV_HEADER_BYTES + dataBytes) await handle.truncate(WAV_HEADER_BYTES + dataBytes);
    return { format, dataBytes, durationMs: dataBytesToMs(format, dataBytes) };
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
      await writeAll(handle, wavHeader(format, 0), 0);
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
    this.#queue(() => writeAll(this.#handle, bytes, position));
    return true;
  }

  /** Writes the sizes known so far into the header. */
  patchHeader(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    const dataBytes = this.#dataBytes;
    this.#queue(() => writeAll(this.#handle, wavHeader(this.#format, dataBytes), 0));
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
      this.#queue(() => writeAll(this.#handle, wavHeader(this.#format, dataBytes), 0));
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
