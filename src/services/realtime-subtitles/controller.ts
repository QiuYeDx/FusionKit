import { useSyncExternalStore } from 'react';
import {
  REALTIME_ERROR_CODES, realtimeSnapshotSchema, type CueEvent, type RealtimeApi, type RealtimeErrorCode, type RealtimeMethod, type RealtimeRequest, type RealtimeResult, type RealtimeStatus, type RealtimeValues,
} from '@/realtime-subtitles/contract';
import { compareCues, unitsOf, type Cue, type CueUnit } from '@/realtime-subtitles/cues';

/**
 * The renderer's view of realtime subtitles: one singleton that stays subscribed when the page closes. The main
 * process owns the session; the sentences have a store of their own, so that the clock does not re-render them.
 */
export class RealtimeClientError extends Error {
  constructor(readonly code: RealtimeErrorCode, options?: ErrorOptions) { super(code, options); this.name = 'RealtimeClientError'; }
}
export const realtimeErrorCodeOf = (error: unknown): RealtimeErrorCode => error instanceof RealtimeClientError ? error.code : 'unknown';

export interface RealtimeState { readonly status: RealtimeStatus | null; readonly error: RealtimeErrorCode | null }

export class RealtimeController {
  #state: RealtimeState = { status: null, error: null };
  #cues = new Map<string, Cue>();
  #units: readonly CueUnit[] = [];
  #sequence = 0;
  readonly #listeners = new Set<() => void>();
  readonly #unitListeners = new Set<() => void>();
  #loading: Promise<void> | undefined;
  #pendingKey?: { action: 'start' | 'export'; session?: string; until: number };
  readonly #keyListeners = new Map<'start' | 'export', () => void>();
  /** Only an in-process, single-use UI handoff across a route change. Nothing in the URL can start capture. */
  requestPanel(action: 'start' | 'export', session?: string) {
    this.#pendingKey = { action, session, until: Date.now() + 5000 };
    this.#deliverKey(action);
  }
  onPanelKey(action: 'start' | 'export', listener: () => void) {
    this.#keyListeners.set(action, listener);
    this.#deliverKey(action);
    return () => { if (this.#keyListeners.get(action) === listener) this.#keyListeners.delete(action); };
  }
  #deliverKey(action: 'start' | 'export') {
    const task = this.#pendingKey, listener = this.#keyListeners.get(action);
    if (!task || task.action !== action || !listener) return;
    this.#pendingKey = undefined;
    if (task.until < Date.now() || (task.session && task.session !== this.#state.status?.session?.id)) return;
    listener();
  }
  #subscribed = false;
  /** Events that came while the snapshot was on its way. */
  #early: CueEvent[] | null = null;

  constructor(private readonly getApi: () => RealtimeApi | undefined = () => typeof window === 'undefined' ? undefined : window.realtimeSubtitles) {}

  getState = () => this.#state;
  getUnits = () => this.#units;
  subscribe = (listener: () => void) => { this.#listeners.add(listener); if (!this.#state.status) void this.load(); return () => { this.#listeners.delete(listener); }; };
  subscribeUnits = (listener: () => void) => { this.#unitListeners.add(listener); if (!this.#state.status) void this.load(); return () => { this.#unitListeners.delete(listener); }; };

  #setStatus(status: RealtimeStatus) {
    const before = this.#state.status;
    if (before && status.revision < before.revision) return;
    this.#state = { status, error: null };
    for (const listener of [...this.#listeners]) listener();
  }
  #onCues(event: CueEvent) {
    if (this.#early) { this.#early.push(event); return; }
    if (event.sequence <= this.#sequence) return;
    // Something was missed: what is on the page may be wrong, so everything is read again.
    if (event.sequence !== this.#sequence + 1) { void this.load(); return; }
    this.#sequence = event.sequence;
    let sorted = true;
    for (const id of event.removed) this.#cues.delete(id);
    for (const cue of event.upsert) { if (this.#cues.get(cue.id)?.beginMs !== cue.beginMs) sorted = false; this.#cues.set(cue.id, cue); }
    if (!sorted) this.#cues = new Map([...this.#cues.values()].sort(compareCues).map(cue => [cue.id, cue]));
    this.#showUnits();
  }
  #showUnits() { this.#units = unitsOf(this.#cues.values()); for (const listener of [...this.#unitListeners]) listener(); }

  load = (): Promise<void> => this.#loading ??= (async () => {
    const api = this.getApi();
    this.#early = [];
    if (api?.supported && !this.#subscribed) {
      this.#subscribed = true;
      api.onStatus(status => this.#setStatus(status));
      api.onCues(event => this.#onCues(event));
    }
    try {
      const parsed = realtimeSnapshotSchema.safeParse(await this.call('getSnapshot', {}));
      if (!parsed.success) throw new RealtimeClientError('unknown', { cause: parsed.error });
      const { status, sequence, cues } = parsed.data;
      this.#cues = new Map(cues.map(cue => [cue.id, cue]));
      this.#sequence = sequence;
      const early = this.#early;
      this.#early = null;
      for (const event of early) this.#onCues(event);
      this.#showUnits();
      this.#setStatus(status);
    } catch (error) {
      this.#early = null;
      this.#state = { ...this.#state, error: realtimeErrorCodeOf(error) };
      for (const listener of [...this.#listeners]) listener();
    }
  })().finally(() => { this.#loading = undefined; });

  /** The value of a request, or a `RealtimeClientError`. */
  call = async <K extends RealtimeMethod>(method: K, request: RealtimeRequest<K>): Promise<RealtimeValues[K]> => {
    const api = this.getApi();
    if (!api?.supported) throw new RealtimeClientError('platform_unsupported');
    let result: RealtimeResult<RealtimeValues[K]>;
    try { result = await (api[method] as unknown as (value: RealtimeRequest<K>) => Promise<RealtimeResult<RealtimeValues[K]>>)(request); } catch (cause) { throw new RealtimeClientError('unknown', { cause }); }
    if (result?.ok === true) return result.value;
    const code = result?.ok === false ? result.error?.code : undefined;
    throw new RealtimeClientError(code && (REALTIME_ERROR_CODES as readonly string[]).includes(code) ? code : 'unknown');
  };
}

let controller: RealtimeController | undefined;
export const getRealtime = () => controller ??= new RealtimeController();
export const useRealtimeState = (target = getRealtime()) => useSyncExternalStore(target.subscribe, target.getState, target.getState);
export const useRealtimeUnits = (target = getRealtime()) => useSyncExternalStore(target.subscribeUnits, target.getUnits, target.getUnits);
