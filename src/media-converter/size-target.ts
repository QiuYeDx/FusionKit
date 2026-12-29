import type { CompressSettings, MediaInfo } from './contract';

export interface SizeBudget {
  bytes: number;
  videoBitRate: number;
  audioBitRate: number;
  reserveBytes: number;
  minimumBitRate: number;
}

export type SizeResult = { ok: true; budget: SizeBudget } | { ok: false; reason: 'unsupported' | 'small' };

export const targetAudioRate = (channels: number | null) =>
  channels === 1 ? 64_000 : 128_000 * Math.ceil(Math.min(channels ?? 2, 8) / 2);

/** Both the renderer and planner use decimal MB. This budget is a starting point, never proof of size. */
export function sizeBudget(media: MediaInfo, settings: CompressSettings): SizeResult {
  const video = media.video.find(v => v.index === media.primaryVideoIndex);
  const bytes = settings.targetBytes;
  if (!bytes || settings.codec !== 'h264' || settings.container !== 'mp4' || settings.discardIfNotSmaller ||
      media.kind !== 'video' || !video || !video.width || !video.height || video.hdr.format !== 'none' ||
      !media.durationUs || media.audio.length !== 1) return { ok: false, reason: 'unsupported' };

  const audio = media.audio[0];
  const seconds = Math.max(media.durationUs, video.durationUs ?? 0, audio.durationUs ?? 0) / 1e6;
  const audioBitRate = targetAudioRate(audio.channels);
  const ratio = Math.min(1, (settings.maxShortSide ?? Infinity) / Math.min(video.width, video.height));
  const pixelsPerSecond = video.width * video.height * ratio ** 2 * (video.fps ?? 30);
  return calculateBudget(bytes, seconds, pixelsPerSecond, audioBitRate);
}

export const safetyCap = (bytes: number) => bytes + Math.max(1_048_576, Math.ceil(bytes / 4));

export function calculateBudget(bytes: number, seconds: number, pixelsPerSecond: number, audioBitRate: number): SizeResult {
  if (!Number.isSafeInteger(bytes) || bytes < 1_000_000 || bytes > 4_000_000_000 || seconds <= 0 ||
    !Number.isFinite(seconds) || !Number.isFinite(pixelsPerSecond) || pixelsPerSecond <= 0) return { ok: false, reason: 'unsupported' };
  const reserveBytes = Math.max(128_000, Math.ceil(bytes * 0.045));
  const available = (bytes - reserveBytes) * 8 / seconds - audioBitRate;
  const minimumBitRate = Math.max(96_000, Math.ceil(pixelsPerSecond * 0.014));
  // A large allowance on a short clip should not ask the encoder for gigabits per second.
  const ceiling = Math.min(100_000_000, Math.max(1_000_000, pixelsPerSecond * 0.24));
  const videoBitRate = Math.floor(Math.min(available, ceiling) / 1000) * 1000;
  return videoBitRate >= minimumBitRate
    ? { ok: true, budget: { bytes, audioBitRate, videoBitRate, reserveBytes, minimumBitRate } }
    : { ok: false, reason: 'small' };
}

/** Keep the audio budget fixed. Never turn a second pass into an unbounded search. */
export function correctedRate(budget: SizeBudget, actual: number): number | null {
  if (!(actual > budget.bytes)) return null;
  const ratio = (budget.bytes - budget.reserveBytes) / actual;
  const corrected = Math.floor(((budget.videoBitRate + budget.audioBitRate) * ratio - budget.audioBitRate) / 1000) * 1000;
  const rate = Math.max(corrected, budget.minimumBitRate);
  return rate < budget.videoBitRate ? rate : null;
}
