import { useSyncExternalStore } from 'react';
import { SignalWatch, type RecorderAlert } from '@/audio-recorder/monitor';
import {
  RECORDER_ERROR_CODES,
  recorderSnapshotSchema,
  type LevelEvent,
  type RecorderApi,
  type RecorderErrorCode,
  type RecorderResult,
  type PreferencesRequest,
  type RecorderSnapshot,
  type ShortcutAction,
  type StartRequest,
} from '@/audio-recorder/contract';

/**
 * The renderer's view of the audio recorder: one module singleton that pages read through
 * `useSyncExternalStore`. The main process owns the recording; this keeps its last snapshot (a
 * snapshot older than the one applied is dropped), and the meter lives in a store of its own so the
 * fifteen events a second re-render only the meter and the timer. The controller stays subscribed
 * when the page unmounts, so a recording made in the background is still followed.
 */

/** A failed `window.audioRecorder` call; `code` selects the message (`recorder:errors.<code>`). */
export class RecorderClientError extends Error {
  constructor(readonly code: RecorderErrorCode, options?: ErrorOptions) {
    super(code, options);
    this.name = 'RecorderClientError';
  }
}

export const recorderErrorCodeOf = (error: unknown): RecorderErrorCode => error instanceof RecorderClientError ? error.code : 'unknown';

const isErrorCode = (value: unknown): value is RecorderErrorCode => typeof value === 'string' && (RECORDER_ERROR_CODES as readonly string[]).includes(value);

/** The value of a successful call, else a `RecorderClientError`; a rejected invoke or a malformed answer is `unknown`. */
export async function unwrapRecorderResult<T>(pending: Promise<RecorderResult<T>>): Promise<T> {
  let result: RecorderResult<T>;
  try {
    result = await pending;
  } catch (cause) {
    throw new RecorderClientError('unknown', { cause });
  }
  if (result?.ok === true) return result.value;
  const code: unknown = result?.ok === false ? result.error?.code : undefined;
  throw new RecorderClientError(isErrorCode(code) ? code : 'unknown');
}

export interface RecorderState {
  /** `idle` before the first subscriber; `failed` when the snapshot could not be read (see `error`). */
  readonly phase: 'idle' | 'loading' | 'ready' | 'failed';
  readonly error: RecorderErrorCode | null;
  readonly snapshot: RecorderSnapshot | null;
}

const EMPTY_STATE: RecorderState = Object.freeze({ phase: 'idle', error: null, snapshot: null });

/** What the meter and the timer show; `recordedMs` is the main process's own count. */
export interface RecorderLevel {
  readonly alerts?: RecorderAlert[];
  readonly dual?: LevelEvent['dual'];
  readonly recordedMs: number;
  readonly peak: readonly [number, number];
  readonly silentMs: number;
}
const NO_LEVEL: RecorderLevel = Object.freeze({ recordedMs: 0, peak: Object.freeze([0, 0]) as readonly [number, number], silentMs: 0 });

/** The last peaks of the running recording, newest last: what the waveform draws. Kept here so it survives leaving the page. */
export const WAVEFORM_POINTS = 400;
export interface RecorderWaveform {
  readonly peaks: readonly (readonly [number, number])[];
  /** Something audible has been recorded. */
  readonly heard: boolean;
}

export interface RecorderControllerOptions {
  readonly getApi?: () => RecorderApi | undefined;
}

type Listener = () => void;

export class RecorderController {
  readonly #getApi: () => RecorderApi | undefined;
  readonly #listeners = new Set<Listener>();
  readonly #levelListeners = new Set<Listener>();
  #state: RecorderState = EMPTY_STATE;
  #level: RecorderLevel = NO_LEVEL;
  readonly #signals = new SignalWatch();
  #dualPeaks: [number, number][] = [];
  getDualPeaks = () => this.#dualPeaks;
  #peaks: (readonly [number, number])[] = [];
  #heard = false;
  /** The peaks during which a mark was set, and how many marks were known by then. */
  readonly #marked = new WeakSet<object>();
  #marks = 0;
  isMarked = (peak: object): boolean => this.#marked.has(peak);
  #load?: Promise<void>;
  #unsubscribe: Array<() => void> = [];
  /** Snapshots that arrive while the first one is being read; the newest wins. */
  #buffer: RecorderSnapshot[] | null = null;

  constructor(options: RecorderControllerOptions = {}) {
    this.#getApi = options.getApi ?? (() => (typeof window === 'undefined' ? undefined : window.audioRecorder));
  }

  getState = (): RecorderState => this.#state;
  getLevel = (): RecorderLevel => this.#level;
  /** Read it when the level changes; the array is the live one. */
  getWaveform = (): RecorderWaveform => ({ peaks: this.#peaks, heard: this.#heard });

  /** The first subscriber reads the snapshot; a failed read is tried again by the next one. */
  subscribe = (listener: Listener): (() => void) => {
    this.#listeners.add(listener);
    if (this.#state.phase === 'idle' || this.#state.phase === 'failed') void this.load();
    return () => { this.#listeners.delete(listener); };
  };

  subscribeLevel = (listener: Listener): (() => void) => {
    this.#levelListeners.add(listener);
    return () => { this.#levelListeners.delete(listener); };
  };

  #emit(change: Partial<RecorderState>) {
    this.#state = Object.freeze({ ...this.#state, ...change });
    for (const listener of [...this.#listeners]) { try { listener(); } catch { /* A view cannot stop the others. */ } }
  }

  #emitLevel(level: RecorderLevel) {
    this.#level = level;
    for (const listener of [...this.#levelListeners]) { try { listener(); } catch { /* Same. */ } }
  }

  #apply(snapshot: RecorderSnapshot) {
    const current = this.#state.snapshot;
    if (current && snapshot.revision <= current.revision) return;
    if (snapshot.phase !== 'recording' || snapshot.waitingForSound || snapshot.activeId !== current?.activeId) {
      this.#signals.reset();
      if (this.#level.alerts?.length) this.#emitLevel({ ...this.#level, alerts: undefined });
    }
    // The meter is only meaningful while a recording runs.
    if (snapshot.phase === 'idle' && !snapshot.testingInput && (this.#level !== NO_LEVEL || this.#peaks.length > 0)) { this.#peaks = []; this.#dualPeaks = []; this.#heard = false; this.#emitLevel(NO_LEVEL); }
    this.#emit({ phase: 'ready', error: null, snapshot });
  }

  load = (): Promise<void> => {
    if (this.#load) return this.#load;
    const api = this.#getApi();
    if (!api || !api.supported) {
      this.#emit({ phase: 'failed', error: 'platform_unsupported' });
      return Promise.resolve();
    }
    if (!this.#unsubscribe.length) {
      this.#unsubscribe = [
        api.onChanged(snapshot => { if (this.#buffer) this.#buffer.push(snapshot); else this.#apply(snapshot); }),
        api.onLevel(event => this.#onLevel(event)),
      ];
    }
    this.#buffer = [];
    this.#load = Promise.resolve().then(async () => {
      const raw = await unwrapRecorderResult(api.getSnapshot());
      const parsed = recorderSnapshotSchema.safeParse(raw);
      if (!parsed.success) throw new RecorderClientError('unknown');
      const buffered = this.#buffer ?? [];
      this.#buffer = null;
      this.#apply(parsed.data);
      for (const snapshot of buffered) this.#apply(snapshot);
    }).catch(error => {
      this.#buffer = null;
      this.#emit({ phase: 'failed', error: recorderErrorCodeOf(error) });
    }).finally(() => { this.#load = undefined; });
    this.#emit({ phase: 'loading', error: null });
    return this.#load;
  };

  #onLevel(event: LevelEvent) {
    if (this.#state.snapshot?.phase !== 'recording' && !this.#state.snapshot?.testingInput) return;
    if (event.dual) {
      this.#dualPeaks.push([event.dual.system, event.dual.input]);
      if (this.#dualPeaks.length > WAVEFORM_POINTS) this.#dualPeaks.shift();
    }
    this.#peaks.push(event.peak);
    const marks = this.#state.snapshot.activeMarks?.length ?? 0;
    if (marks > this.#marks) for (const peak of [this.#peaks.at(-1), this.#dualPeaks.at(-1)]) if (peak) this.#marked.add(peak);
    this.#marks = marks;
    if (this.#peaks.length > WAVEFORM_POINTS) this.#peaks.splice(0, this.#peaks.length - WAVEFORM_POINTS);
    if (this.#state.snapshot.testingInput ? Math.max(...event.peak) >= 0.008 : event.silentMs === 0) this.#heard = true;
    const snapshot = this.#state.snapshot;
    const alerts = snapshot.phase === 'recording' && !snapshot.waitingForSound
      ? this.#signals.update(event, snapshot.mix, snapshot.inputLabel !== undefined) : [];
    this.#emitLevel({ recordedMs: event.recordedMs, ...(alerts.length && { alerts }), ...(event.dual ? { dual: event.dual } : {}), peak: event.peak, silentMs: event.silentMs });
  }

  #invoke<T>(send: (api: RecorderApi) => Promise<RecorderResult<T>>): Promise<T> {
    const api = this.#getApi();
    if (!api || !api.supported) return Promise.reject(new RecorderClientError('platform_unsupported'));
    let pending: Promise<RecorderResult<T>>;
    try { pending = send(api); } catch (cause) { return Promise.reject(new RecorderClientError('unknown', { cause })); }
    return unwrapRecorderResult(pending);
  }

  listInputs = () => this.#invoke(api => api.listInputs());
  testInput = async (inputId: string, mix?: StartRequest['mix'], excludeOwnAudio?: boolean): Promise<void> => {
    await this.#invoke(api => api.testInput({ inputId, ...mix && { mix, excludeOwnAudio } }));
  };
  storageBudget = () => this.#invoke(api => api.storageBudget());
  editMarks = (request: Parameters<RecorderApi['editMarks']>[0]) => this.#invoke(api => api.editMarks(request));
  stopInputTest = async (): Promise<void> => { await this.#invoke(api => api.stopInputTest()); };
  start = async (request: StartRequest): Promise<void> => { await this.#invoke(api => api.start(request)); };
  pause = async (): Promise<void> => { await this.#invoke(api => api.pause()); };
  resume = async (): Promise<void> => { await this.#invoke(api => api.resume()); };
  mark = async (): Promise<boolean> => (await this.#invoke(api => api.mark())).marked;
  cancelStart = async (): Promise<void> => { await this.#invoke(api => api.stop({ startingOnly: true })); };
  stop = async (): Promise<void> => { await this.#invoke(api => api.stop()); };
  discardActive = async (): Promise<void> => { await this.#invoke(api => api.discardActive()); };
  /** False when the dialog was cancelled. */
  pickOutputDirectory = async (): Promise<boolean> => (await this.#invoke(api => api.pickOutputDirectory())).changed;
  resetOutputDirectory = async (): Promise<void> => { await this.#invoke(api => api.resetOutputDirectory()); };
  recover = async (id: string, keepTracks?: boolean): Promise<void> => { await this.#invoke(api => api.recover(keepTracks === undefined ? { id } : { id, keepTracks })); };
  remove = async (id: string): Promise<void> => { await this.#invoke(api => api.remove({ id })); };
  reveal = async (id: string, role?: import("@/audio-recorder/contract").Role): Promise<void> => { await this.#invoke(api => api.reveal({ id, role })); };
  open = async (id: string): Promise<void> => { await this.#invoke(api => api.open({ id })); };
  listen = (id: string) => this.#invoke(api => api.listen({ id }));
  rename = (id: string, name: string) => this.#invoke(api => api.rename({ id, name }));
  /** Where a saved recording is, to hand it to Subtitle Studio. */
  transcriptionSource = async (id: string, role?: 'system' | 'input'): Promise<string> =>
    (await this.#invoke(api => api.transcriptionSource({ id, ...role && { role } }))).path;
  openPrivacySettings = async (): Promise<void> => { await this.#invoke(api => api.openPrivacySettings()); };
  openInConverter = (id: string) => this.#invoke(api => api.openInConverter({ id }));
  /** Moves the saved file to the recycle bin and removes the record. */
  trashRecording = async (id: string, tracks?: import("@/audio-recorder/contract").Role[]): Promise<void> => { await this.#invoke(api => api.trashRecording({ id, tracks })); };
  /** Removes the records of saved recordings (their files stay); how many went. */
  clearFinished = async (): Promise<number> => (await this.#invoke(api => api.clearFinished())).removed;
  setShortcutsEnabled = async (enabled: boolean): Promise<void> => { await this.#invoke(api => api.setShortcutsEnabled({ enabled })); };
  setShortcut = async (action: ShortcutAction, accelerator: string | null): Promise<void> => { await this.#invoke(api => api.setShortcut({ action, accelerator })); };
  resetShortcuts = async (): Promise<void> => { await this.#invoke(api => api.resetShortcuts()); };
  holdShortcuts = async (hold: boolean): Promise<void> => { await this.#invoke(api => api.holdShortcuts({ hold })); };
  /** Tells the main process what a recording started by a shortcut uses. */
  syncPreferences = async (request: PreferencesRequest): Promise<void> => { await this.#invoke(api => api.syncPreferences(request)); };

  /** Test and application teardown only. */
  dispose = (): void => {
    for (const off of this.#unsubscribe) off();
    this.#unsubscribe = [];
    this.#listeners.clear();
    this.#levelListeners.clear();
  };
}

export const createRecorderController = (options: RecorderControllerOptions = {}) => new RecorderController(options);

let controller: RecorderController | undefined;
export function getRecorderController(): RecorderController {
  return controller ??= createRecorderController();
}

export function useRecorderState(target: RecorderController = getRecorderController()): RecorderState {
  return useSyncExternalStore(target.subscribe, target.getState, target.getState);
}

export function useCaptureActive(): boolean {
  const { snapshot } = useRecorderState();
  return !!snapshot?.activeId || !!snapshot?.testingInput || snapshot?.phase === 'starting';
}

export function useRecorderLevel(target: RecorderController = getRecorderController()): RecorderLevel {
  return useSyncExternalStore(target.subscribeLevel, target.getLevel, target.getLevel);
}
