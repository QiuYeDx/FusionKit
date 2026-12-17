import { describe, expect, it } from 'vitest';
import { stripTrailingMediaExtension } from './media-file-name';
import { CUE_MEDIA_EXTENSIONS } from '../subtitle-studio/cue-audio';
import { convertSubtitle } from '../../electron/main/conversion/converter';

describe('shared embedded media extension naming', () => {
  it.each([...CUE_MEDIA_EXTENSIONS])('strips %s case-insensitively using converter semantics', extension => {
    expect(stripTrailingMediaExtension(`Episode.01.${extension.toUpperCase()}`)).toBe('Episode.01');
    expect(convertSubtitle({ fileName: `Episode.01.${extension.toUpperCase()}.srt`, fileContent: '1\n00:00:01,000 --> 00:00:02,000\nHello\n', from: 'SRT', to: 'LRC', stripMediaExt: true }).outputFileName).toBe('Episode.01.lrc');
  });
  it.each(['Episode.01', 'file.wav.notes', '.wav', 'song.unknown'])('preserves unrelated names: %s', name => {
    expect(stripTrailingMediaExtension(name)).toBe(name);
  });
  it('removes only one embedded extension and keeps the converter opt-out', () => {
    expect(stripTrailingMediaExtension('song.wav.mp4')).toBe('song.wav');
    expect(convertSubtitle({ fileName: 'song.wav.srt', fileContent: '1\n00:00:01,000 --> 00:00:02,000\nHello\n', from: 'SRT', to: 'LRC', stripMediaExt: false }).outputFileName).toBe('song.wav.lrc');
  });
});
