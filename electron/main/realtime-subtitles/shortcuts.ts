import {
  CAPTION_KEYS, DEFAULT_CAPTION_KEYS, captionKeySettings,
  type CaptionAction, type CaptionKeyChange, type CaptionKeySettings, type CaptionKeyState,
} from '../../../src/realtime-subtitles/shortcuts';
import type { RealtimeStatus } from '../../../src/realtime-subtitles/contract';
import { JsonSetting } from '../audio-recorder/settings';
import { RealtimeError } from './errors';

interface KeyRegistry {
  isRegistered(accelerator: string): boolean;
  register(accelerator: string, run: () => void): boolean;
  unregister(accelerator: string): void;
}

type Scope = Pick<RealtimeStatus, 'phase' | 'preview' | 'session'>;
const defaults = (): CaptionKeySettings => ({ enabled: true, bindings: { ...DEFAULT_CAPTION_KEYS } });

function available(action: CaptionAction, status: Scope) {
  const { phase, preview, session } = status;
  if (action === 'start') return phase === 'idle';
  if (action === 'stop') return phase !== 'idle' && phase !== 'stopping';
  if (action === 'pause') return phase === 'running' || phase === 'reconnecting' || phase === 'paused';
  if (action === 'save' || action === 'export') return !!session && phase !== 'starting' && phase !== 'stopping';
  return preview || phase !== 'idle';
}

/** Register only the keys that make sense now. Never ask Electron to release a key which
 * was claimed by a different tool, and never rebind on every audio meter update. */
export class CaptionShortcuts {
  readonly #settings: JsonSetting<CaptionKeySettings>;
  readonly #active = new Map<CaptionAction, string>();
  readonly #conflicts = new Set<CaptionAction>();
  readonly #last = new Map<CaptionAction, number>();
  readonly #busy = new Set<CaptionAction>();
  #status?: Scope;
  #scope = '';
  #held?: ReturnType<typeof setTimeout>;
  #closed = false;
  #writing: Promise<void> = Promise.resolve();

  constructor(file: string, private readonly registry: KeyRegistry, private readonly run: (action: CaptionAction) => Promise<void>,
    private readonly notify: () => void, private readonly fail: (error: unknown) => void) {
    this.#settings = new JsonSetting({ file, initial: defaults(), schema: captionKeySettings });
  }
  async load() {
    await this.#settings.load();
    this.#apply();
  }
  get lock() { return this.#active.get('lock') ?? null; }
  state(): CaptionKeyState {
    const { enabled, bindings } = this.#settings.get();
    return { enabled, bindings: Object.fromEntries(CAPTION_KEYS.map(action => [action, {
      accelerator: bindings[action], status: this.#active.has(action) ? 'active' : this.#conflicts.has(action) ? 'unavailable' : 'inactive',
    }])) as CaptionKeyState['bindings'] };
  }

  follow(status: Scope) {
    this.#status = status;
    const scope = CAPTION_KEYS.filter(action => available(action, status)).join(',');
    if (this.#scope === scope) return;
    this.#scope = scope;
    this.#apply();
  }

  /** The capture button temporarily suspends the hotkeys while recording a new chord. */
  releaseHold() {
    if (!this.#held) return;
    clearTimeout(this.#held);
    this.#held = undefined;
    this.#apply();
    this.notify();
  }
  change(change: CaptionKeyChange): Promise<void> {
    if (this.#closed) return Promise.reject(new RealtimeError('busy'));
    if (change.kind === 'hold') {
      if (!change.hold) this.releaseHold();
      else {
        clearTimeout(this.#held);
        this.#held = setTimeout(() => this.releaseHold(), 30_000);
        this.#apply();
        this.notify();
      }
      return Promise.resolve();
    }
    const write = async () => {
      const current = this.#settings.get();
      const next = change.kind === 'reset' ? defaults() : change.kind === 'enabled' ? { ...current, enabled: change.enabled }
        : { ...current, bindings: { ...current.bindings, [change.action]: change.accelerator } };
      if (!captionKeySettings.safeParse(next).success) throw new RealtimeError('shortcut_duplicate');
      try { await this.#settings.set(next); } catch { throw new RealtimeError('save_failed'); }
      if (!this.#closed) { this.#apply(); this.notify(); }
    };
    const work = this.#writing.then(write, write);
    this.#writing = work.catch(() => undefined);
    return work;
  }

  #press(action: CaptionAction, key: string) {
    if (this.#closed || this.#held || this.#active.get(action) !== key || !this.#status || !available(action, this.#status)) return;
    const now = Date.now(), last = this.#last.get(action) ?? -Infinity;
    this.#last.set(action, now);
    if (now - last < 600 || this.#busy.has(action)) return;
    this.#busy.add(action);
    void this.run(action).catch(this.fail).finally(() => this.#busy.delete(action));
  }
  #apply() {
    const { enabled, bindings } = this.#settings.get();
    const wants = (action: CaptionAction) => !this.#closed && !this.#held && enabled && !!this.#status && available(action, this.#status);
    for (const [action, key] of this.#active) {
      if (wants(action) && bindings[action] === key) continue;
      try { this.registry.unregister(key); } catch { /* may have gone on shutdown */ }
      this.#active.delete(action);
    }
    this.#conflicts.clear();
    for (const action of CAPTION_KEYS) {
      const key = bindings[action];
      if (!wants(action) || !key || this.#active.has(action)) continue;
      try {
        if (!this.registry.isRegistered(key) && this.registry.register(key, () => this.#press(action, key))) {
          this.#active.set(action, key);
          continue;
        }
      } catch { /* native registration failed */ }
      this.#conflicts.add(action);
    }
  }
  close() {
    this.#closed = true;
    clearTimeout(this.#held);
    this.#apply();
    return this.#writing;
  }
}
