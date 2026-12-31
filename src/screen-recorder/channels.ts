import { screenRequestSchemas, type ScreenMethod } from './contract';

/** IPC channel names of the screen recorder. The preload bundle imports this file, so it depends on zod only. */
export const SCREEN_CHANNEL_PREFIX = 'screen-recorder:';
export const SCREEN_METHODS = Object.freeze(Object.keys(screenRequestSchemas) as ScreenMethod[]);
export const screenChannel = (method: ScreenMethod) => SCREEN_CHANNEL_PREFIX + method;
export const SCREEN_EVENTS = { changed: 'screen-recorder:changed', progress: 'screen-recorder:progress', refused: 'screen-recorder:refused' } as const;

/** Between the main process and its own hidden pages; the public bridges never reach them (FK-PIT-0007). */
export const SCREEN_HOST_CHANNELS = {
  ready: 'screen-recorder-host:ready', command: 'screen-recorder-host:command', inputs: 'screen-recorder-host:inputs',
  acquired: 'screen-recorder-host:acquired', chunk: 'screen-recorder-host:chunk', progress: 'screen-recorder-host:progress',
  stopped: 'screen-recorder-host:stopped', ended: 'screen-recorder-host:ended', failed: 'screen-recorder-host:failed',
} as const;
/** The floating controls: their state goes in, the button that was pressed comes out. */
export const SCREEN_CONTROLS_CHANNELS = { ready: 'screen-recorder-controls:ready', state: 'screen-recorder-controls:state', press: 'screen-recorder-controls:press' } as const;
export const SCREEN_REGION_CHANNELS = { ready: 'screen-recorder-region:ready', show: 'screen-recorder-region:show', done: 'screen-recorder-region:done' } as const;
