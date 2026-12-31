import { recorderPlatformOf, recorderUnsupportedReason } from '../../src/audio-recorder/contract';
import { SCREEN_EVENTS, SCREEN_METHODS, screenChannel } from '../../src/screen-recorder/channels';
import { screenErrorCodeSchema, screenProgressSchema, screenSnapshotSchema, type ScreenApi } from '../../src/screen-recorder/contract';

type Listener = (event: unknown, payload: unknown) => void;
export interface ScreenIpcRenderer {
  invoke(channel: string, payload?: unknown): Promise<any>;
  on(channel: string, listener: Listener): unknown;
  removeListener(channel: string, listener: Listener): unknown;
}

/** `window.screenRecorder`: one method per request, and two events; an event that fails its schema is dropped. */
export function createScreenRecorderApi(ipc: ScreenIpcRenderer, platform: string = process.platform, systemVersion: string = process.getSystemVersion?.() ?? ''): ScreenApi {
  const subscribe = <T>(channel: string, schema: { safeParse(value: unknown): { success: boolean; data?: T } }) => (listener: (value: T) => void) => {
    const handler: Listener = (_event, payload) => { const parsed = schema.safeParse(payload); if (parsed.success) listener(parsed.data as T); };
    ipc.on(channel, handler);
    return () => { ipc.removeListener(channel, handler); };
  };
  return Object.freeze({
    supported: recorderUnsupportedReason(platform, systemVersion) === null,
    platform: recorderPlatformOf(platform),
    ...Object.fromEntries(SCREEN_METHODS.map(method => [method, (request: unknown) => ipc.invoke(screenChannel(method), request ?? {})])),
    onChanged: subscribe(SCREEN_EVENTS.changed, screenSnapshotSchema),
    onProgress: subscribe(SCREEN_EVENTS.progress, screenProgressSchema),
    onRefused: subscribe(SCREEN_EVENTS.refused, screenErrorCodeSchema),
  }) as unknown as ScreenApi;
}

/** The legacy `window.ipcRenderer` bridge reaches neither the recorder nor its hidden pages (`screen-recorder-host:`, `screen-recorder-region:`). */
export function assertLegacyScreenRecorderChannelAllowed(channel: string): void {
  if (channel.startsWith('screen-recorder')) throw new Error('Screen recorder IPC is restricted. Use screenRecorder instead.');
}
