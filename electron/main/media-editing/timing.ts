import { RATE } from '../../../src/audio-editor/timeline';
import type { AudioStreamInfo, MediaInfo, VideoStreamInfo } from '../../../src/media-converter/contract';

const ticks = (us: number) => Math.round(us * RATE / 1e6);

function streamEnd(stream: VideoStreamInfo | AudioStreamInfo, start: number) {
  if (stream.durationUs === null) return undefined;
  // Matroska's DURATION tag is an end timestamp. A normal stream duration is a length.
  return (stream.durationIsEnd ? 0 : start) + ticks(stream.durationUs);
}

export function audioCoverage(track: AudioStreamInfo, first: number) {
  if (track.startTimeUs === undefined) return undefined;
  const start = ticks(track.startTimeUs);
  const end = streamEnd(track, start);
  if (end === undefined || end <= start) return undefined;
  return { start: start - first, end: end - first };
}

/** Video projects share one presentation timeline across all audio tracks and external captions. */
export function editorTiming(info: MediaInfo, audio: AudioStreamInfo) {
  const video = info.video.find(v => v.index === info.primaryVideoIndex);
  const container = ticks(info.startTimeUs ?? 0);
  if (!video) return { frames: ticks(audio.durationUs ?? info.durationUs ?? 0) };
  const first = video.startTimeUs === undefined ? container : ticks(video.startTimeUs);
  const start = audio.startTimeUs === undefined ? first : ticks(audio.startTimeUs);
  const videoEnd = streamEnd(video, first) ?? (info.durationUs ? container + ticks(info.durationUs) : streamEnd(audio, start));
  const frames = (videoEnd ?? first) - first;
  return { frames, clock: { origin: first - container, start: start - first, end: (streamEnd(audio, start) ?? first + frames) - first } };
}
