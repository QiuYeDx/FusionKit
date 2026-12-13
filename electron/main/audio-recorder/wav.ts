/**
 * 16-bit PCM WAV, the format of the recorder's spool file (design D-3). The header is written with
 * placeholder sizes first and patched while recording, so a file whose writer was killed is still
 * readable once `repairedWavSizes` has set the sizes from the file's length.
 */

export const WAV_HEADER_BYTES = 44;
export const BYTES_PER_SAMPLE = 2;
const MAX_UINT32 = 0xffff_ffff;

export interface WavFormat {
  sampleRate: number;
  channels: number;
}

export function wavHeader(format: WavFormat, dataBytes: number): Buffer {
  if (!Number.isInteger(format.sampleRate) || format.sampleRate < 8_000 || format.sampleRate > 384_000) throw new RangeError('The sample rate is invalid.');
  if (!Number.isInteger(format.channels) || format.channels < 1 || format.channels > 8) throw new RangeError('The channel count is invalid.');
  if (!Number.isSafeInteger(dataBytes) || dataBytes < 0 || dataBytes > MAX_UINT32 - 36) throw new RangeError('The WAV data size is out of range.');
  const blockAlign = format.channels * BYTES_PER_SAMPLE;
  const header = Buffer.alloc(WAV_HEADER_BYTES);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(format.channels, 22);
  header.writeUInt32LE(format.sampleRate, 24);
  header.writeUInt32LE(format.sampleRate * blockAlign, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(BYTES_PER_SAMPLE * 8, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

export interface ParsedWavHeader extends WavFormat {
  dataBytesInHeader: number;
}

/** Reads the 44-byte header this module writes; anything else (extra chunks, other formats) is null. */
export function parseWavHeader(bytes: Uint8Array): ParsedWavHeader | null {
  if (bytes.length < WAV_HEADER_BYTES) return null;
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  if (view.toString('ascii', 0, 4) !== 'RIFF' || view.toString('ascii', 8, 12) !== 'WAVE' || view.toString('ascii', 12, 16) !== 'fmt '
    || view.readUInt32LE(16) !== 16 || view.readUInt16LE(20) !== 1 || view.readUInt16LE(34) !== BYTES_PER_SAMPLE * 8
    || view.toString('ascii', 36, 40) !== 'data') return null;
  const channels = view.readUInt16LE(22);
  const sampleRate = view.readUInt32LE(24);
  if (channels < 1 || channels > 8 || sampleRate < 8_000 || sampleRate > 384_000) return null;
  return { channels, sampleRate, dataBytesInHeader: view.readUInt32LE(40) };
}

/** The sizes a file of `fileBytes` really holds: whole sample frames after the header. */
export function repairedDataBytes(format: WavFormat, fileBytes: number): number {
  const blockAlign = format.channels * BYTES_PER_SAMPLE;
  const payload = Math.max(0, fileBytes - WAV_HEADER_BYTES);
  return payload - (payload % blockAlign);
}

export const framesToMs = (frames: number, sampleRate: number): number => Math.round((frames * 1000) / sampleRate);
export const dataBytesToMs = (format: WavFormat, dataBytes: number): number =>
  framesToMs(dataBytes / (format.channels * BYTES_PER_SAMPLE), format.sampleRate);

/** Float samples in -1..1 to little-endian 16-bit, clamped and rounded. */
export function floatToPcm16(samples: Float32Array): Buffer {
  const out = Buffer.allocUnsafe(samples.length * BYTES_PER_SAMPLE);
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i];
    const clamped = value > 1 ? 1 : value < -1 ? -1 : value;
    // NaN compares false both ways and falls through as 0.
    const int = Number.isNaN(clamped) ? 0 : Math.round(clamped < 0 ? clamped * 32768 : clamped * 32767);
    out.writeInt16LE(int, i * BYTES_PER_SAMPLE);
  }
  return out;
}
