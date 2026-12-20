import { CAPTURE_CHANNELS, CAPTURE_SAMPLE_RATE } from '../../../src/audio-recorder/contract';
import type { InputDevice, RecorderErrorCode } from '../../../src/audio-recorder/contract';
import type { PcmBlock } from './pcm';

/**
 * Where the audio comes from (design §5.2). The session depends only on this: the first backend is
 * the hidden capture window (`host.ts`); a native WASAPI helper (increment I3) would be another one.
 */

export type SourceEndReason = 'track_ended' | 'host_crashed' | 'closed';

/** Capture could not start for a reason the user can act on. */
export class SourceStartError extends Error {
  constructor(readonly code: RecorderErrorCode, message: string) {
    super(message);
    this.name = 'SourceStartError';
  }
}

export interface SourceFormat {
  sampleRate: number;
  channels: number;
}

/** The format the system itself reports for the captured stream, when it does (a field is null when it does not). */
export interface SourceOrigin {
  sampleRate: number | null;
  channels: number | null;
}

export interface SourceStart extends SourceFormat {
  input?: InputDevice;
  origin?: SourceOrigin;
}

export interface PcmFrameSource {
  /** Starts capture; resolves with what the source delivers, rejects when capture cannot start. Starting again after `onEnded` is allowed. */
  listInputs?(): Promise<InputDevice[]>;
  start(options: { excludeOwnAudio: boolean; inputId?: string; dual?: boolean; paused?: boolean }): Promise<SourceStart>;
  setPaused?(paused: boolean): void;
  /** Stops capture and releases everything; safe to call when nothing runs. */
  stop(): Promise<void>;
  /** Blocks of about 100 ms. One listener; setting it replaces the last. */
  setBlockListener(listener: ((block: PcmBlock) => void) | null): void;
  /** The capture ended on its own (the track ended, the window crashed). Not called for `stop()`. */
  setEndListener(listener: ((reason: SourceEndReason) => void) | null): void;
}

/** What the session records at: everything the source delivers is converted to this. */
export const SESSION_FORMAT: SourceFormat = Object.freeze({ sampleRate: CAPTURE_SAMPLE_RATE, channels: CAPTURE_CHANNELS });
