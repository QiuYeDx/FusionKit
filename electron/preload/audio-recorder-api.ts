import { RECORDER_CHANNELS, recorderChangedEventSchema, recorderLevelEventSchema } from '../../src/audio-recorder/channels';
import { recorderPlatformOf, recorderUnsupportedReason, recordingFormatsFor, type RecorderApi } from '../../src/audio-recorder/contract';

type Listener = (event: unknown, payload: unknown) => void;

/** The part of `ipcRenderer` the API uses. */
export interface RecorderIpcRenderer {
  invoke(channel: string, payload?: unknown): Promise<any>;
  on(channel: string, listener: Listener): unknown;
  removeListener(channel: string, listener: Listener): unknown;
}

/**
 * `window.audioRecorder` (design §7): one method per request channel, `supported`, and the two
 * event subscriptions; an event that fails its schema is dropped. No method takes a path or a
 * file: the folder comes from a dialog in the main process and a recording is named by its id.
 */
export function createAudioRecorderApi(ipc: RecorderIpcRenderer, platform: string = process.platform, systemVersion: string = process.getSystemVersion?.() ?? ''): RecorderApi {
  const C = RECORDER_CHANNELS;
  const subscribe = <T>(channel: string, parse: (payload: unknown) => { success: true; data: T } | { success: false }) => (listener: (value: T) => void) => {
    const handler: Listener = (_event, payload) => {
      const parsed = parse(payload);
      if (parsed.success) listener(parsed.data);
    };
    ipc.on(channel, handler);
    return () => { ipc.removeListener(channel, handler); };
  };
  return Object.freeze({
    supported: recorderUnsupportedReason(platform, systemVersion) === null,
    platform: recorderPlatformOf(platform),
    formats: [...recordingFormatsFor(platform)],
    listInputs: () => ipc.invoke(C.listInputs, {}),
    testInput: request => ipc.invoke(C.testInput, request),
    storageBudget: () => ipc.invoke(C.storageBudget, {}),
    editMarks: request => ipc.invoke(C.editMarks, request),
    stopInputTest: () => ipc.invoke(C.stopInputTest, {}),
    getSnapshot: () => ipc.invoke(C.getSnapshot, {}),
    start: request => ipc.invoke(C.start, request),
    pause: () => ipc.invoke(C.pause, {}),
    resume: () => ipc.invoke(C.resume, {}),
    mark: () => ipc.invoke(C.mark, {}),
    stop: request => ipc.invoke(C.stop, request?.startingOnly ? { startingOnly: true } : {}),
    discardActive: () => ipc.invoke(C.discardActive, {}),
    pickOutputDirectory: () => ipc.invoke(C.pickOutputDirectory, {}),
    resetOutputDirectory: () => ipc.invoke(C.resetOutputDirectory, {}),
    recover: request => ipc.invoke(C.recover, { id: request?.id, keepTracks: request?.keepTracks }),
    remove: request => ipc.invoke(C.remove, { id: request?.id }),
    reveal: request => ipc.invoke(C.reveal, { id: request?.id, role: request?.role }),
    open: request => ipc.invoke(C.open, { id: request?.id }),
    listen: request => ipc.invoke(C.listen, { id: request?.id }),
    rename: request => ipc.invoke(C.rename, { id: request?.id, name: request?.name }),
    transcriptionSource: request => ipc.invoke(C.transcriptionSource, request),
    openPrivacySettings: () => ipc.invoke(C.openPrivacySettings, {}),
    openInConverter: request => ipc.invoke(C.openInConverter, { id: request?.id }),
    trashRecording: request => ipc.invoke(C.trashRecording, { id: request?.id, tracks: request?.tracks }),
    clearFinished: () => ipc.invoke(C.clearFinished, {}),
    setShortcutsEnabled: request => ipc.invoke(C.setShortcutsEnabled, { enabled: request?.enabled }),
    setShortcut: request => ipc.invoke(C.setShortcut, { action: request?.action, accelerator: request?.accelerator }),
    resetShortcuts: () => ipc.invoke(C.resetShortcuts, {}),
    holdShortcuts: request => ipc.invoke(C.holdShortcuts, { hold: request?.hold }),
    syncPreferences: request => ipc.invoke(C.syncPreferences, request),
    onChanged: subscribe(C.changed, payload => recorderChangedEventSchema.safeParse(payload)),
    onLevel: subscribe(C.level, payload => recorderLevelEventSchema.safeParse(payload)),
  } satisfies RecorderApi);
}
