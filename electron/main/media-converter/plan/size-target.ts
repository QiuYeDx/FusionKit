import { safetyCap, type SizeBudget } from '../../../../src/media-converter/size-target';
import type { AudioStreamInfo, MediaInfo, VideoStreamInfo } from '../../../../src/media-converter/contract';
import type { EncodeSpec, OptionPair, PlannedOutput } from './types';

/** A Matroska DURATION tag names the end on the source clock, not the track length. */
function streamLength(stream: AudioStreamInfo | VideoStreamInfo) {
  if (stream.durationUs === null) return null;
  return stream.durationUs - (stream.durationIsEnd ? stream.startTimeUs ?? 0 : 0);
}

/** A readable, small MP4 can still have an incomplete picture or a truncated soundtrack.
 * Use each stream's own length. Short clips cannot use the general converter's 2 s tolerance. */
export function completeSizedOutput(source: MediaInfo, result: MediaInfo) {
  const picture = source.video.find(v => v.index === source.primaryVideoIndex);
  const sound = source.audio[0];
  const video = result.video[0], audio = result.audio[0];
  if (!picture || !sound || result.video.length !== 1 || result.audio.length !== 1 ||
      video.codec !== 'h264' || audio.codec !== 'aac' || !result.durationUs) return false;
  const close = (actual: number | null, expected: number | null, tolerance: number) =>
    actual !== null && actual > 0 && (expected === null || (expected > 0 &&
      Math.abs(actual - expected) <= Math.min(tolerance, expected * 0.1)));
  const offset = Math.max(0, (picture.startTimeUs ?? source.startTimeUs ?? 0) - (source.startTimeUs ?? 0));
  const expectedVideo = streamLength(picture) ?? (source.durationUs ? source.durationUs - offset : null);
  const twoFrames = Math.ceil(2_000_000 / (picture.fps ?? 25));
  return expectedVideo !== null && close(streamLength(video), expectedVideo, Math.min(250_000, Math.max(40_000, twoFrames))) &&
    close(streamLength(audio), streamLength(sound), 150_000);
}

/** Preserve this machine's encoder, filters and muxing plan, replacing only its quality controls. */
export function atBitRate(encode: EncodeSpec, rate: number): EncodeSpec {
  const remove = new Set(['b', 'q', 'cq', 'global_quality', 'qvbr_quality_level', 'look_ahead', 'look_ahead_depth']);
  if (encode.encoder === 'h264_mf') { remove.add('rate_control'); remove.add('quality'); }
  if (encode.encoder === 'h264_amf') remove.add('rc');
  const params: OptionPair[] = encode.params.filter(([key]) => !remove.has(key));
  if (encode.encoder === 'h264_mf') params.push(['rate_control', 'cbr']);
  if (encode.encoder === 'h264_amf') params.push(['rc', 'cbr']);
  params.push(['b', String(rate)]);
  return { ...encode, params, maxBitRate: rate };
}

export function withSizeBudget(output: PlannedOutput, target: SizeBudget): PlannedOutput {
  return {
    ...output,
    target,
    // -fs is an emergency stop, deliberately above the publication limit. A truncated MP4
    // cannot pass simply because the byte count was small enough.
    capBytes: safetyCap(target.bytes),
    capSemantics: 'output_cap_exceeded',
    streams: output.streams.map(stream => stream.source.kind === 'video' && stream.action === 'encode'
      ? { ...stream, encode: atBitRate(stream.encode, target.videoBitRate) } : stream),
  };
}
