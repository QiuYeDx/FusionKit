import type { SpeechResult } from './asr';
import { FRAME_MS, SPEECH_RATE } from './pcm';
import { speechContent } from '../../../src/realtime-subtitles/cues';
import type { SentenceSilence } from '../../../src/realtime-subtitles/contract';

/** Long mixed speech may never reach the service's absolute silence threshold.
 * Look for a dip relative to the preceding 2.5 s, on the exact PCM going to recognition.
 * No timer cuts through sustained speech. A decision is possible only on an open hypothesis. */
export class TurnBoundary {
  #history: number[] = [];
  #open?: { sentence: number; begin: number; content: number; at: number; punctuation: boolean };

  observe(result: SpeechResult, sent: number) {
    if (this.#open && result.sentence < this.#open.sentence) return;
    if (result.final || !result.text.trim()) { this.#open = undefined; return; }
    // A recognizer can reset begin_time to the latest phrase even though the
    // earlier words are still waiting on the same sentence_id's final.
    const previous = this.#open?.sentence === result.sentence ? this.#open.begin : sent;
    this.#open = {
      sentence: result.sentence, begin: Math.min(previous, result.beginMs ?? previous), content: speechContent(result.text).length,
      at: sent, punctuation: /[。？！!?…][」』”’)]*$/u.test(result.text.trim()),
    };
  }

  push(frame: Buffer, sent: number, silence: SentenceSilence): boolean {
    if (silence === 1200 || frame.length !== 2 * SPEECH_RATE * FRAME_MS / 1000) return false;
    let power = 0;
    for (let i = 0; i < frame.length; i += 2) power += frame.readInt16LE(i) ** 2;
    power /= frame.length / 2;
    const history = this.#history;
    history.push(power);
    if (history.length > 25) history.shift();
    const open = this.#open;
    if (!open || open.content < 4 || history.length < 20 || sent - open.at > 2000) return false;
    const age = sent - open.begin, threshold = silence === 500 ? 2800 : 4200;
    const quick = silence === 500 && age >= 1700 && age < threshold;
    if (age < threshold && !quick) return false;
    // True silence is already handled by VAD. Don't rotate on an empty or muted track.
    if (power < 32 ** 2) return false;
    const window = history.slice(0, -2).sort((a, b) => a - b);
    const high = window[Math.floor(window.length * 0.82)];
    if (high < 120 ** 2) return false;
    // A short reply can be followed by a long stretch of quiet music. In fast
    // mode only, accept a deeper, sustained dip (at least 300 ms, ~15 dB).
    if (quick) {
      return history.slice(-3).every(p => p > 32 ** 2 && p < high * 0.03) && power <= history.at(-2)! * 2.2;
    }
    const fraction = open.punctuation ? 0.27 : age >= threshold + 2200 ? 0.22 : 0.15;
    const prev = history.at(-2)!;
    // Require two low frames and no onset at the end of the dip.
    return power < high * fraction && prev < high * fraction * 1.35 && power <= prev * 2.2;
  }
}
