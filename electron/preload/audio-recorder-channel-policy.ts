import { RECORDER_CHANNEL_PREFIX } from '../../src/audio-recorder/channels';

/**
 * The legacy `window.ipcRenderer` bridge never reaches the audio recorder: its channels go through
 * `window.audioRecorder` only. The prefix check also covers the capture window's internal
 * `audio-recorder-host:` channels (FK-PIT-0007).
 */
export function assertLegacyAudioRecorderChannelAllowed(channel: string): void {
  if (channel.startsWith(RECORDER_CHANNEL_PREFIX) || channel.startsWith('audio-recorder-host:')) throw new Error('Audio recorder IPC is restricted. Use audioRecorder instead.');
}
