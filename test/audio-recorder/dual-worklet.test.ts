import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { preferencesRequestSchema } from '../../src/audio-recorder/contract';
import { defaultPreferences } from '../../electron/main/audio-recorder/settings';

type Pair = { system: ArrayBuffer; input: ArrayBuffer; sequence: number; missing: number };
function processor(onBlock: (data: Pair) => void) {
  let instance!: { process(input: Float32Array[][]): boolean; port: { onmessage(e: { data: number }): void } };
  const code = readFileSync(new URL('../../public/audio-recorder-worklet.js', import.meta.url), 'utf8');
  runInNewContext(code, {
    sampleRate: 48000, Float32Array,
    AudioWorkletProcessor: class { port = { postMessage: onBlock }; },
    registerProcessor: (_name: string, Processor: new (options: unknown) => typeof instance) => {
      instance = new Processor({ processorOptions: { dual: true } });
    },
  });
  return instance;
}

it('keeps two hours of 128-frame quanta aligned across 72,000 worklet messages (accelerated, no device clock)', () => {
  let count = 0, first = -1, last = -1, bad = 0;
  const worklet = processor(block => {
    const a = new Float32Array(block.system), b = new Float32Array(block.input);
    if (block.sequence !== count || a.length !== 9600 || b.length !== 9600 || block.missing) bad++;
    // The markers are 31 samples apart on the two input channels.
    if (count === 0 || count === 71999 || count % 1000 === 0) {
      const delta = (b.indexOf(1) - a.indexOf(1)) / 2;
      if (first < 0) first = delta;
      last = delta;
      if (delta !== 31) bad++;
    }
    count++;
  });
  const left = new Float32Array(128), right = new Float32Array(128);
  left[0] = 1; right[31] = 1;
  const quantum = [[left], [right]];
  for (let i = 0; i < 48000 * 7200 / 128; i++) worklet.process(quantum);
  expect({ count, first, last, bad }).toEqual({ count: 72000, first: 31, last: 31, bad: 0 });
}, 90000);

it('pads only the missing source, flags it separately from silence and resumes on the next shared frame', () => {
  const blocks: Pair[] = [];
  const worklet = processor(data => blocks.push(data));
  const source = [[new Float32Array(4800).fill(0.5)], [new Float32Array(4800).fill(0.2)]];
  for (const mask of [1, 2, 3, 0]) {
    worklet.port.onmessage({ data: mask });
    worklet.process(source);
  }
  for (const block of blocks) {
    expect(new Float32Array(block.system)[0]).toBeCloseTo(block.missing & 1 ? 0 : 0.5);
    expect(new Float32Array(block.input)[1]).toBeCloseTo(block.missing & 2 ? 0 : 0.2);
  }
  expect(blocks.map(b => b.missing)).toEqual([1, 2, 3, 0]);
});

it('does not allow dual capture to enter unattended shortcut preferences', () => {
  const preferences = defaultPreferences('win32');
  expect(preferencesRequestSchema.safeParse(preferences).success).toBe(true);
  expect(preferencesRequestSchema.safeParse({ ...preferences, start: { ...preferences.start,
    mix: { system: 50, input: 50, keepTracks: true } } }).success).toBe(false);
});
