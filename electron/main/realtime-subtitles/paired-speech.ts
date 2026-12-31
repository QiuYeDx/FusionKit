import { SpeechError, type SpeechTask, type SpeechTaskHandlers, type SpeechResult } from './asr';

/** Two aligned audio channels, two recognition tasks. Start and stop as a pair. No channel may
 * start sending before both have opened. Cumulative receipts must be tracked separately. */
export class PairedSpeech implements SpeechTask {
  readonly #system: SpeechTask;
  readonly #mic: SpeechTask;
  readonly #billed = [0, 0];
  #state: 'starting' | 'running' | 'finishing' | 'closed' = 'starting';
  #failure: SpeechError | null = null;
  #ended = 0;

  constructor(create: (handlers: SpeechTaskHandlers) => SpeechTask, private readonly shared: SpeechTaskHandlers,
    onMic: (results: SpeechResult[]) => void) {
    const handlers = (index: number): SpeechTaskHandlers => ({
      onResults: results => {
        if (this.#state === 'running' || this.#state === 'finishing') (index ? onMic : shared.onResults)(results);
      },
      onBilled: seconds => {
        if (this.#state === 'closed') return;
        this.#billed[index] = Math.max(this.#billed[index], seconds);
        shared.onBilled(this.#billed[0] + this.#billed[1]);
      },
      onEnd: failure => this.#end(failure),
    });
    this.#system = create(handlers(0));
    this.#mic = create(handlers(1));
  }

  get buffered() { return Math.max(this.#system.buffered, this.#mic.buffered); }

  async start() {
    try {
      await Promise.all([this.#system.start(), this.#mic.start()]);
      if (this.#state !== 'starting') throw this.#failure ?? new SpeechError({ code: 'network', retryable: true });
      this.#state = 'running';
    } catch (error) { this.destroy(); throw error; }
  }
  send(frame: Buffer, input?: Buffer) {
    if (this.#state !== 'running' || !input) return;
    this.#system.send(frame);
    this.#mic.send(input);
  }
  async finish() {
    if (this.#state !== 'running') { this.destroy(); return; }
    this.#state = 'finishing';
    try { await Promise.all([this.#system.finish(), this.#mic.finish()]); }
    finally { if (this.#ended < 2) this.destroy(); }
  }
  #end(failure: SpeechError | null) {
    if (this.#state === 'closed') return;
    this.#ended++;
    this.#failure ??= failure;
    if (this.#state === 'finishing') {
      if (this.#ended === 2) { this.#state = 'closed'; this.shared.onEnd(this.#failure); }
    } else this.destroy();
  }
  destroy() {
    if (this.#state === 'closed') return;
    const wasStarted = this.#state !== 'starting';
    this.#state = 'closed';
    this.#system.destroy();
    this.#mic.destroy();
    if (wasStarted) this.shared.onEnd(this.#failure ?? new SpeechError({ code: 'network', retryable: true }));
  }
}
