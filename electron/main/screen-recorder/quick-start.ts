import { frameOn, type QuickStartPlan, type ScreenErrorCode, type ScreenSnapshot, type ScreenSource, type ScreenStart } from '../../../src/screen-recorder/contract';
import { ScreenRecorderError } from './errors';

/**
 * The key that starts a recording while another program is in front, a game for example (design.md §5). The page
 * says what it records and with which settings; what cannot be recorded is told, never replaced by something else.
 */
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
  refused: (code: ScreenErrorCode) => void;
  log: (message: string, error?: unknown) => void;
}

export class QuickStart {
  readonly #deps: QuickStartDependencies;
  #plan: QuickStartPlan | null = null;
  #held: string | null = null;
  #pressed = false;

  constructor(deps: QuickStartDependencies) { this.#deps = deps; }

  state(): ScreenSnapshot['shortcuts']['start'] { return this.#plan?.key ? { accelerator: this.#plan.key, active: this.#held === this.#plan.key } : null; }

  set(plan: QuickStartPlan) {
    this.#plan = plan;
    if (this.#held && this.#held === plan.key) return;
    this.#release();
    if (!plan.key) return;
    try { if (this.#deps.shortcuts.register(plan.key, () => { void this.press(); })) this.#held = plan.key; }
    catch (error) { this.#deps.log('The start shortcut could not be registered.', error); }
  }

  async press(): Promise<void> {
    const plan = this.#plan;
    if (!plan || this.#pressed || this.#deps.busy()) return;
    this.#pressed = true;
    try {
      const { source, region } = await this.#find(plan);
      // At once: whoever presses the key is already where they want to be. A window that is not in front stays, because
      // bringing it back afterwards would take the focus from the game.
      await this.#deps.start({ ...plan.settings, sourceId: source.id, region, countdown: 0, minimize: plan.settings.minimize && this.#deps.focused() });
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

  #release() {
    if (this.#held) { try { this.#deps.shortcuts.unregister(this.#held); } catch (error) { this.#deps.log('The start shortcut could not be released.', error); } }
    this.#held = null;
  }
  dispose() { this.#plan = null; this.#release(); }
}
