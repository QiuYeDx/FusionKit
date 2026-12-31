import { frameOn, type QuickStartPlan, type ScreenErrorCode, type ScreenSnapshot, type ScreenSource, type ScreenStart } from '../../../src/screen-recorder/contract';
import { ScreenRecorderError } from './errors';

const actions = ['start', 'region'] as const;
type Action = typeof actions[number];
type Bindings = Pick<ScreenSnapshot['shortcuts'], Action>;
const keyFor = (plan: QuickStartPlan, action: Action) => action === 'start' ? plan.key : plan.regionKey;

/** Both global shortcuts work while another program is in front (design.md §5). */
export interface QuickStartDependencies {
  shortcuts: { register(accelerator: string, run: () => void): boolean; unregister(accelerator: string): void };
  busy: () => boolean;
  /** The screens or windows there are now. Fails without the permission. */
  list: (kind: ScreenSource['kind']) => Promise<ScreenSource[]>;
  /** Of these screens the one the user is at. */
  atCursor: (screens: readonly ScreenSource[]) => ScreenSource | undefined;
  /** FusionKit itself is in front. */
  focused: () => boolean;
  start: (request: ScreenStart) => Promise<unknown>;
  selectAndStart: (source: ScreenSource, settings: QuickStartPlan['settings'], texts: QuickStartPlan['regionTexts']) => Promise<void>;
  refused: (code: ScreenErrorCode) => void;
  log: (message: string, error?: unknown) => void;
}

export class QuickStart {
  readonly #deps: QuickStartDependencies;
  #plan: QuickStartPlan | null = null;
  #held = new Map<Action, string>();
  #pressed = false;

  constructor(deps: QuickStartDependencies) { this.#deps = deps; }

  state(): Bindings {
    const binding = (action: Action) => {
      const accelerator = this.#plan && keyFor(this.#plan, action);
      return accelerator ? { accelerator, active: this.#held.get(action) === accelerator } : null;
    };
    return { start: binding('start'), region: binding('region') };
  }

  set(plan: QuickStartPlan) {
    this.#plan = plan;
    // Release changed keys first, including when the bindings swap places.
    for (const action of actions) if (this.#held.get(action) !== keyFor(plan, action)) this.#release(action);
    for (const action of actions) {
      const key = keyFor(plan, action);
      if (!key || this.#held.has(action)) continue;
      try {
        if (this.#deps.shortcuts.register(key, () => { void this.press(action); })) this.#held.set(action, key);
      } catch (error) { this.#deps.log('The start shortcut could not be registered.', error); }
    }
  }

  async press(action: Action = 'start'): Promise<void> {
    const plan = this.#plan;
    if (!plan || !keyFor(plan, action) || this.#pressed || this.#deps.busy()) return;
    this.#pressed = true;
    try {
      // At once: whoever presses the key is already where they want to be. A window that is not in front stays, because
      // bringing it back afterwards would take the focus from the game.
      const settings = { ...plan.settings, countdown: 0 as const, minimize: plan.settings.minimize && this.#deps.focused() };
      if (action === 'region') {
        const source = this.#deps.atCursor(await this.#deps.list('screen'));
        if (!this.#plan || this.#deps.busy()) return;
        if (!source) throw new ScreenRecorderError('source_missing', 'Cannot identify the screen at the pointer.');
        await this.#deps.selectAndStart(source, settings, plan.regionTexts);
      } else {
        const { source, region } = await this.#find(plan);
        if (!this.#plan || this.#deps.busy()) return;
        await this.#deps.start({ ...settings, sourceId: source.id, region });
      }
    } catch (error) {
      const code = error instanceof ScreenRecorderError ? error.code : 'unknown';
      if (code === 'busy') return;
      this.#deps.log('A recording could not be started by the shortcut.', error);
      this.#deps.refused(code);
    } finally { this.#pressed = false; }
  }

  async #find({ mode, sourceId, region }: QuickStartPlan): Promise<{ source: ScreenSource; region: ScreenStart['region'] }> {
    if (mode === 'window' ? !sourceId : mode === 'region' && !region) throw new ScreenRecorderError('nothing_chosen', 'Nothing was chosen on the page.');
    const found = await this.#deps.list(mode === 'window' ? 'window' : 'screen');
    const chosen = found.find(source => source.id === sourceId);
    if (mode === 'region') {
      const source = [chosen, ...found].find(source => frameOn(region, source));
      if (source) return { source, region: frameOn(region, source) };
    } else {
      const source = chosen ?? (sourceId ? undefined : this.#deps.atCursor(found) ?? found[0]);
      if (source) return { source, region: null };
    }
    throw new ScreenRecorderError('source_missing', 'What was chosen is not there any more.');
  }

  #release(action: Action) {
    const key = this.#held.get(action);
    if (key) { try { this.#deps.shortcuts.unregister(key); } catch (error) { this.#deps.log('The start shortcut could not be released.', error); } }
    this.#held.delete(action);
  }
  dispose() { this.#plan = null; for (const action of actions) this.#release(action); }
}
