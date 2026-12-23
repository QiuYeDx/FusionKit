import type { PreferencesRequest, ShortcutAction } from '../../../src/audio-recorder/contract';
import type { RecorderService } from './service';

/**
 * What a global shortcut does (the page is usually not in front, so every result is told with a
 * short system notification). A shortcut that makes no sense now does nothing: pausing while idle,
 * starting while a recording runs. Discarding loses audio for good, so it asks once more: the
 * second press within a few seconds does it.
 */

export const DISCARD_CONFIRM_WINDOW_MS = 4_000;

export interface RecorderCommandsOptions {
  service: Pick<RecorderService, 'start' | 'pause' | 'resume' | 'mark' | 'stop' | 'discardActive' | 'snapshot'>;
  /** The start settings and messages the page last sent. */
  preferences: () => PreferencesRequest;
  /** Shows a short message the system's way; it must stay silent (a sound would be recorded). */
  notify: (message: string) => void;
  /** A monotonic clock in ms. */
  now: () => number;
  log?: (message: string, error?: unknown) => void;
}

export class RecorderCommands {
  readonly #options: RecorderCommandsOptions;
  #discard: { id: string; until: number } | null = null;

  constructor(options: RecorderCommandsOptions) {
    this.#options = options;
  }

  async run(action: ShortcutAction): Promise<void> {
    const { service, notify, now } = this.#options;
    const { notices, start } = this.#options.preferences();
    const { phase, activeId } = service.snapshot();
    if (action !== 'discard' || activeId !== this.#discard?.id) this.#discard = null;

    switch (action) {
      case 'start':
        if (phase !== 'idle') return;
        try {
          await service.start(start);
          if (service.snapshot().phase === 'recording') notify(notices.started);
        } catch (error) {
          this.#options.log?.('A recording could not be started from a shortcut.', error);
          notify(notices.failed);
        }
        return;
      case 'pause':
        if (phase === 'recording') { service.pause(); notify(notices.paused); }
        else if (phase === 'paused') { service.resume(); notify(notices.resumed); }
        return;
      case 'mark':
        if (phase === 'recording' && service.mark() && notices.marked) notify(notices.marked);
        return;
      case 'stop':
        if (phase === 'idle') return;
        await service.stop();
        if (phase !== 'starting') notify(notices.stopped);
        return;
      case 'discard': {
        if (phase === 'idle' || !activeId) return;
        const at = now();
        if (!this.#discard || at > this.#discard.until) {
          this.#discard = { id: activeId, until: at + DISCARD_CONFIRM_WINDOW_MS };
          notify(notices.discardArm);
          return;
        }
        this.#discard = null;
        await service.discardActive();
        notify(notices.discarded);
        return;
      }
    }
  }
}
