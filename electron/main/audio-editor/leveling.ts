import { blocksOf } from '../../../src/audio-editor/pauses';
import { levelCurve, timelinePower } from '../../../src/audio-editor/loudness';
import type { Measured } from '../../../src/audio-editor/contract';
import type { Edit } from '../../../src/audio-editor/timeline';
import { roles, type Role } from '../../../src/audio-recorder/contract';
import { peaks, type Input } from './render';

/** What is known of how loud an open file is, so that it is measured only once. */
export class Loudness {
  private power = new Map<string, number[]>();
  private curve?: { key: string; gains: Float32Array };
  private key(track: number, block: number, role?: Role) { return [track, role, block].join(); }

  async measure(input: Input, block: number, role?: Role): Promise<Measured> {
    const measured = await peaks(input, block, role);
    this.power.set(this.key(input.track.index, block, role), measured.power);
    return measured;
  }
  /** The input with what an edit with leveling needs. The page has usually read every block already. */
  async prepare(input: Input, edit: Edit): Promise<Input> {
    if (!edit.leveling) return input;
    const track = input.track.index;
    const key = JSON.stringify([track, edit.parts, edit.stems, edit.leveling]);
    if (this.curve?.key !== key) {
      for (const block of blocksOf(edit.parts)) for (const role of edit.stems ? roles : [undefined]) {
        input.signal.throwIfAborted();
        if (!this.power.has(this.key(track, block, role))) await this.measure(input, block, role);
      }
      this.curve = { key, gains: levelCurve(timelinePower(edit, (block, role) => this.power.get(this.key(track, block, role))), edit.leveling).gains };
    }
    return { ...input, curve: this.curve.gains };
  }
}
