import {
  SHORTCUT_ACTIONS, type ShortcutAction, type ShortcutBinding, type ShortcutsState,
} from '../../../src/audio-recorder/contract';
import { RecorderError } from './service';
import { defaultShortcutSettings, type JsonSetting, type ShortcutSettings } from './settings';

/**
 * The recorder's global shortcuts (they work while another program is in front, which is when a
 * recording is started or stopped). They are registered with the system only while switched on, a
 * key another program already holds is reported as `unavailable` instead of failing, and every
 * change is saved before it is applied. What a shortcut does lives in `commands.ts`.
 */

/** A hold never lasts longer than this, whatever the page does. */
export const HOLD_LIMIT_MS = 30_000;

export interface GlobalShortcutLike {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
}

export interface RecorderShortcutsOptions {
  settings: JsonSetting<ShortcutSettings>;
  globalShortcut: GlobalShortcutLike;
  /** What a pressed shortcut does; a throw is logged, never raised into the system's callback. */
  run: (action: ShortcutAction) => void | Promise<void>;
  /** Called after every change of what is registered, so a new snapshot can go out. */
  onChange: () => void;
  log?: (message: string, error?: unknown) => void;
}

export class RecorderShortcuts {
  readonly #options: RecorderShortcutsOptions;
  readonly #log: (message: string, error?: unknown) => void;
  /** The accelerators this object holds with the system now. */
  readonly #held = new Map<ShortcutAction, string>();
  readonly #unavailable = new Set<ShortcutAction>();
  #disposed = false;
  #holding = false;
  #holdTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: RecorderShortcutsOptions) {
    this.#options = options;
    this.#log = options.log ?? (() => undefined);
  }

  /** Registers what the loaded settings ask for. */
  initialize(): void {
    this.#apply();
  }

  state(): ShortcutsState {
    const { enabled, bindings } = this.#options.settings.get();
    const entry = (action: ShortcutAction): ShortcutBinding => ({
      accelerator: bindings[action],
      status: !enabled || !bindings[action] ? 'inactive' : this.#unavailable.has(action) ? 'unavailable' : this.#held.has(action) ? 'active' : 'inactive',
    });
    return { enabled, bindings: { start: entry('start'), pause: entry('pause'), mark: entry('mark'), stop: entry('stop'), discard: entry('discard') } };
  }

  async setEnabled(enabled: boolean): Promise<void> {
    const current = this.#options.settings.get();
    if (current.enabled === enabled) return;
    await this.#options.settings.set({ ...current, enabled });
    this.#apply();
  }

  /** `accelerator` null removes the shortcut. Two actions never share a key. */
  async setBinding(action: ShortcutAction, accelerator: string | null): Promise<void> {
    const current = this.#options.settings.get();
    if (accelerator !== null) {
      const clash = SHORTCUT_ACTIONS.find(other => other !== action && current.bindings[other]?.toLowerCase() === accelerator.toLowerCase());
      if (clash) throw new RecorderError('shortcut_conflict', 'Another action already uses this shortcut.');
    }
    await this.#options.settings.set({ ...current, bindings: { ...current.bindings, [action]: accelerator } });
    this.#apply();
  }

  /** Puts the default keys back; whether the shortcuts are on stays as it is. */
  async reset(): Promise<void> {
    const current = this.#options.settings.get();
    await this.#options.settings.set({ ...current, bindings: defaultShortcutSettings().bindings });
    this.#apply();
  }

  /**
   * Lets go of every key while the page records a new one (a key that is still registered would act
   * instead of being typed). It ends by itself, so a page that vanishes cannot leave the shortcuts off.
   */
  hold(hold: boolean): void {
    if (this.#holdTimer) { clearTimeout(this.#holdTimer); this.#holdTimer = null; }
    if (hold === this.#holding) return;
    this.#holding = hold;
    if (hold) {
      this.#holdTimer = setTimeout(() => { this.#holdTimer = null; this.#holding = false; this.#apply(); }, HOLD_LIMIT_MS);
      this.#holdTimer.unref?.();
    }
    this.#apply();
  }

  /** Gives every key back to the system. */
  dispose(): void {
    this.#disposed = true;
    if (this.#holdTimer) clearTimeout(this.#holdTimer);
    this.#release();
  }

  #release() {
    for (const accelerator of this.#held.values()) {
      try { this.#options.globalShortcut.unregister(accelerator); } catch (error) { this.#log('A shortcut could not be released.', error); }
    }
    this.#held.clear();
    this.#unavailable.clear();
  }

  #apply() {
    if (this.#disposed) return;
    this.#release();
    const { enabled, bindings } = this.#options.settings.get();
    if (enabled && !this.#holding) {
      for (const action of SHORTCUT_ACTIONS) {
        const accelerator = bindings[action];
        if (!accelerator) continue;
        let registered = false;
        try {
          registered = this.#options.globalShortcut.register(accelerator, () => {
            Promise.resolve().then(() => this.#options.run(action)).catch(error => this.#log(`The ${action} shortcut failed.`, error));
          });
        } catch (error) {
          this.#log(`The shortcut ${accelerator} could not be registered.`, error);
        }
        if (registered) this.#held.set(action, accelerator);
        else this.#unavailable.add(action);
      }
    }
    this.#options.onChange();
  }
}
