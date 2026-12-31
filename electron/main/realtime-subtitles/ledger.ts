import type { RealtimeUsage, SessionLimits, TranslationEngine } from '../../../src/realtime-subtitles/contract';
import { PRICES, tokenCost, type Region, type TokenPrice } from '../../../src/realtime-subtitles/pricing';
import { FRAME_MS } from './pcm';

interface SpeechCharge { sentMs: number; billed: number; state: 'open' | 'finished' | 'lost' }
interface Reservation { input: number; output: number }

/**
 * What a session has cost (design §7): confirmed by the service, reserved for what is under way, and unknown
 * for what was sent and never answered. Nothing is sent that would go over the limit, and what is unknown
 * counts in full.
 */
export class Ledger {
  readonly #speech = new Map<number, SpeechCharge>();
  readonly #reserved = new Set<Reservation>();
  readonly #perSecond: number;
  /** Null: the task model, which is limited by tokens. */
  readonly #price: TokenPrice | null;
  readonly #taskPrice: TokenPrice | null;
  #input = 0;
  #output = 0;
  #requests = 0;
  #unknown: Reservation[] = [];

  constructor(public limits: SessionLimits, region: Region, engine: TranslationEngine, taskPrice: TokenPrice | null) {
    this.#perSecond = PRICES[region].asrPerSecond;
    this.#price = engine === 'task-model' ? null : PRICES[region].mt[engine];
    this.#taskPrice = engine === 'task-model' && taskPrice && (taskPrice.input > 0 || taskPrice.output > 0) ? taskPrice : null;
  }

  #cost() {
    let confirmed = 0, pending = 0, unknown = 0, sentMs = 0, billedSeconds = 0;
    for (const { sentMs: sent, billed, state } of this.#speech.values()) {
      sentMs += sent;
      billedSeconds += billed;
      confirmed += billed * this.#perSecond;
      // The service bills up to the last sentence, so what was sent is the most it can be.
      const rest = Math.max(0, sent / 1000 - billed) * this.#perSecond;
      if (state === 'open') pending += rest;
      else if (state === 'lost') unknown += rest;
    }
    if (this.#price) {
      confirmed += tokenCost(this.#price, this.#input, this.#output);
      for (const { input, output } of this.#reserved) pending += tokenCost(this.#price, input, output);
      for (const { input, output } of this.#unknown) unknown += tokenCost(this.#price, input, output);
    }
    return { confirmed, pending, unknown, sentMs, billedSeconds };
  }
  #total() { const { confirmed, pending, unknown } = this.#cost(); return confirmed + pending + unknown; }

  /** One more frame of sound; false when it would go over the budget. */
  sendFrame(epoch: number, streams: 1 | 2 = 1): boolean {
    // Admit both channels atomically. The session clock still advances only once.
    if (this.#total() + this.#perSecond * FRAME_MS * streams / 1000 > this.limits.budget) return false;
    const charge = this.#speech.get(epoch) ?? { sentMs: 0, billed: 0, state: 'open' as const };
    charge.sentMs += FRAME_MS * streams;
    this.#speech.set(epoch, charge);
    return true;
  }
  /** The service counts up within a task, so the largest number is the one that holds. */
  billed(epoch: number, seconds: number) { const charge = this.#speech.get(epoch); if (charge) charge.billed = Math.max(charge.billed, seconds); }
  /** `known`: the task finished as it should, so its last count is the bill. */
  endSpeech(epoch: number, known: boolean) { const charge = this.#speech.get(epoch); if (charge?.state === 'open') charge.state = known ? 'finished' : 'lost'; }

  /** Null when a translation of this size would go over the limit. */
  reserve(input: number, output: number): Reservation | null {
    if (this.#price) { if (this.#total() + tokenCost(this.#price, input, output) > this.limits.budget) return null; }
    else {
      const held = [...this.#reserved, ...this.#unknown].reduce((sum, item) => sum + item.input + item.output, this.#input + this.#output);
      if (held + input + output > this.limits.tokens) return null;
    }
    const reservation = { input, output };
    this.#reserved.add(reservation);
    this.#requests++;
    return reservation;
  }
  /** `usage` null: sent, and nobody knows whether it was billed. */
  settle(reservation: Reservation, usage: { input: number; output: number } | null) {
    if (!this.#reserved.delete(reservation)) return;
    if (usage) { this.#input += usage.input; this.#output += usage.output; } else this.#unknown.push(reservation);
  }
  /** Never reached the service. */
  release(reservation: Reservation) { if (this.#reserved.delete(reservation)) this.#requests--; }

  get budgetReached() { return this.#total() + this.#perSecond * FRAME_MS / 1000 > this.limits.budget; }

  usage(): RealtimeUsage {
    const { confirmed, pending, unknown, sentMs, billedSeconds } = this.#cost();
    return {
      sentSeconds: sentMs / 1000, billedSeconds, requests: this.#requests, inputTokens: this.#input, outputTokens: this.#output, unknownRequests: this.#unknown.length,
      cost: { confirmed, pending, unknown }, taskModelCost: this.#taskPrice && tokenCost(this.#taskPrice, this.#input, this.#output),
    };
  }
}
export type { Reservation };
export const NO_USAGE: RealtimeUsage = Object.freeze({ sentSeconds: 0, billedSeconds: 0, requests: 0, inputTokens: 0, outputTokens: 0, unknownRequests: 0, cost: Object.freeze({ confirmed: 0, pending: 0, unknown: 0 }), taskModelCost: null });
