import { realtimeRequestSchemas, type RealtimeMethod } from './contract';

/** IPC channel names of realtime subtitles. The preload bundle imports this file, so it depends on zod only. */
export const REALTIME_CHANNEL_PREFIX = 'realtime-subtitles:';
export const REALTIME_METHODS = Object.freeze(Object.keys(realtimeRequestSchemas) as RealtimeMethod[]);
export const realtimeChannel = (method: RealtimeMethod) => REALTIME_CHANNEL_PREFIX + method;
export const REALTIME_EVENTS = { shortcut: 'realtime-subtitles:shortcut', status: 'realtime-subtitles:status', cues: 'realtime-subtitles:cues' } as const;

/** Between the main process and the subtitle window with its panel; the public bridges never reach them (FK-PIT-0007). */
export const REALTIME_OVERLAY_CHANNELS = {
  ready: 'realtime-subtitles-overlay:ready', view: 'realtime-subtitles-overlay:view', press: 'realtime-subtitles-overlay:press', move: 'realtime-subtitles-overlay:move', hover: 'realtime-subtitles-overlay:hover', adjust: 'realtime-subtitles-overlay:adjust',
} as const;
