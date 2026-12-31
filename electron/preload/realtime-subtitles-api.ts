import { recorderPlatformOf, recorderUnsupportedReason } from '../../src/audio-recorder/contract';
import { REALTIME_EVENTS, REALTIME_METHODS, realtimeChannel } from '../../src/realtime-subtitles/channels';
import { cueEventSchema, realtimeStatusSchema, shortcutEventSchema, type RealtimeApi } from '../../src/realtime-subtitles/contract';

type Listener = (event: unknown, payload: unknown) => void;
export interface RealtimeIpcRenderer {
  invoke(channel: string, payload?: unknown): Promise<any>;
  on(channel: string, listener: Listener): unknown;
  removeListener(channel: string, listener: Listener): unknown;
}

/** `window.realtimeSubtitles`: one method per request, and validated events; an event that fails its schema is dropped. */
export function createRealtimeSubtitlesApi(ipc: RealtimeIpcRenderer, platform: string = process.platform, systemVersion: string = process.getSystemVersion?.() ?? ''): RealtimeApi {
  const subscribe = <T>(channel: string, schema: { safeParse(value: unknown): { success: boolean; data?: T } }) => (listener: (value: T) => void) => {
    const handler: Listener = (_event, payload) => { const parsed = schema.safeParse(payload); if (parsed.success) listener(parsed.data as T); };
    ipc.on(channel, handler);
    return () => { ipc.removeListener(channel, handler); };
  };
  return Object.freeze({
    supported: recorderUnsupportedReason(platform, systemVersion) === null,
    platform: recorderPlatformOf(platform),
    ...Object.fromEntries(REALTIME_METHODS.map(method => [method, (request: unknown) => ipc.invoke(realtimeChannel(method), request ?? {})])),
    onStatus: subscribe(REALTIME_EVENTS.status, realtimeStatusSchema),
    onShortcut: subscribe(REALTIME_EVENTS.shortcut, shortcutEventSchema),
    onCues: subscribe(REALTIME_EVENTS.cues, cueEventSchema),
  }) as unknown as RealtimeApi;
}

/** The legacy `window.ipcRenderer` bridge reaches neither the session nor the subtitle window. */
export function assertLegacyRealtimeSubtitlesChannelAllowed(channel: string): void {
  if (channel.startsWith('realtime-subtitles')) throw new Error('Realtime subtitles IPC is restricted. Use realtimeSubtitles instead.');
}
