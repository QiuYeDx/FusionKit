import { CUE_MEDIA_EXTENSIONS } from '../../../src/subtitle-studio/cue-audio';
import { collectTypedPaths } from '../fs/typed-paths';
import type { NativeInputSelection } from './drop-input-service';

/** The audio and video the transcription picker offers: the same as for listening to a cue. */
export const TRANSCRIPTION_MEDIA_EXTENSIONS = CUE_MEDIA_EXTENSIONS;
/** A directory walk stops here; the caller pages through what it found. */
export const TRANSCRIPTION_PATH_SCAN_LIMIT = 2000;

/** Media under paths the user typed: files as they are, folders' audio and video in name order. */
export function collectTranscriptionMediaPaths(inputs: readonly string[], options: { recursive?: boolean; filesOnly?: boolean } = {}): Promise<NativeInputSelection[]> {
  return collectTypedPaths(inputs, { extensions: TRANSCRIPTION_MEDIA_EXTENSIONS, ...options, limit: TRANSCRIPTION_PATH_SCAN_LIMIT });
}
