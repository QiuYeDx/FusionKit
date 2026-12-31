import { useSyncExternalStore } from 'react';
import {
  SCREEN_ERROR_CODES, screenSnapshotSchema, type ScreenApi, type ScreenErrorCode, type ScreenMethod, type ScreenProgress, type ScreenRequest, type ScreenResult, type ScreenSnapshot, type ScreenValues,
} from '@/screen-recorder/contract';

/**
 * The renderer's view of the screen recorder: one singleton that stays subscribed when the page closes. The main
 * process owns the recording; the progress has a store of its own, so that ten events a second re-render only
 * the clock and the meters.
 */
export class ScreenClientError extends Error {
  constructor(readonly code: ScreenErrorCode, options?: ErrorOptions) { super(code, options); this.name = 'ScreenClientError'; }
}
export const screenErrorCodeOf = (error: unknown): ScreenErrorCode => error instanceof ScreenClientError ? error.code : 'unknown';

export interface ScreenState { readonly snapshot: ScreenSnapshot | null; readonly error: ScreenErrorCode | null }
const NO_PROGRESS: ScreenProgress = Object.freeze({ recordedMs: 0, bytes: 0, system: null, microphone: null, systemLost: false, microphoneLost: false, slowedTo: null, capturedFps: null, captureSlow: false });

export class ScreenRecorderController {
  #state: ScreenState = { snapshot: null, error: null };
  #progress: ScreenProgress = NO_PROGRESS;
  readonly #listeners = new Set<() => void>();
  readonly #progressListeners = new Set<() => void>();
  #loading: Promise<void> | undefined;
  #subscribed = false;

  constructor(private readonly getApi: () => ScreenApi | undefined = () => typeof window === 'undefined' ? undefined : window.screenRecorder) {}

  getState = () => this.#state;
  getProgress = () => this.#progress;
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    if (!this.#state.snapshot) void this.load();
    return () => { this.#listeners.delete(listener); };
  };
  subscribeProgress = (listener: () => void) => { this.#progressListeners.add(listener); return () => { this.#progressListeners.delete(listener); }; };

  #apply(snapshot: ScreenSnapshot) {
    const before = this.#state.snapshot;
    if (before && snapshot.revision <= before.revision) return;
    if (snapshot.activeId !== before?.activeId) this.#show(NO_PROGRESS);
    this.#state = { snapshot, error: null };
    for (const listener of [...this.#listeners]) listener();
  }
  #show(progress: ScreenProgress) {
    if (progress === this.#progress) return;
    this.#progress = progress;
    for (const listener of [...this.#progressListeners]) listener();
  }

  /** The start key was pressed and nothing could be recorded. */
  onRefused = (listener: (code: ScreenErrorCode) => void): (() => void) => this.getApi()?.onRefused(listener) ?? (() => undefined);

  /** Reads the snapshot; also the way to look again after the user changed a system setting. */
  load = (): Promise<void> => this.#loading ??= (async () => {
    const api = this.getApi();
    if (api?.supported && !this.#subscribed) {
      this.#subscribed = true;
      api.onChanged(snapshot => this.#apply(snapshot));
      api.onProgress(progress => this.#show(progress));
    }
    try {
      const parsed = screenSnapshotSchema.safeParse(await this.call('getSnapshot', {}));
      if (!parsed.success) throw new ScreenClientError('unknown');
      this.#apply(parsed.data);
    } catch (error) {
      this.#state = { ...this.#state, error: screenErrorCodeOf(error) };
      for (const listener of [...this.#listeners]) listener();
    }
  })().finally(() => { this.#loading = undefined; });

  /** The value of a request, or a `ScreenClientError`. */
  call = async <K extends ScreenMethod>(method: K, request: ScreenRequest<K>): Promise<ScreenValues[K]> => {
    const api = this.getApi();
    if (!api?.supported) throw new ScreenClientError('platform_unsupported');
    let result: ScreenResult<ScreenValues[K]>;
    try { result = await (api[method] as (value: ScreenRequest<K>) => Promise<ScreenResult<ScreenValues[K]>>)(request); } catch (cause) { throw new ScreenClientError('unknown', { cause }); }
    if (result?.ok === true) return result.value;
    const code = result?.ok === false ? result.error?.code : undefined;
    throw new ScreenClientError(code && (SCREEN_ERROR_CODES as readonly string[]).includes(code) ? code : 'unknown');
  };
}

let controller: ScreenRecorderController | undefined;
export const getScreenRecorder = () => controller ??= new ScreenRecorderController();
export const useScreenState = (target = getScreenRecorder()) => useSyncExternalStore(target.subscribe, target.getState, target.getState);
export const useScreenProgress = (target = getScreenRecorder()) => useSyncExternalStore(target.subscribeProgress, target.getProgress, target.getProgress);
/** Something is being recorded or about to be. */
export const useScreenRecording = (): boolean => { const { snapshot } = useScreenState(); return !!snapshot && snapshot.phase !== 'idle'; };
