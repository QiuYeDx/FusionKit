import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportSubtitles } from '../../src/realtime-subtitles/export';
import { DEFAULT_OVERLAY, type CueEvent, type RealtimeStatus, type StartRequest } from '../../src/realtime-subtitles/contract';
import type { PcmBlock } from '../../electron/main/audio-recorder/pcm';
import { SourceStartError, type PcmFrameSource } from '../../electron/main/audio-recorder/source';
import { SpeechError, type SpeechResult, type SpeechTask, type SpeechTaskHandlers } from '../../electron/main/realtime-subtitles/asr';
import { RealtimeService } from '../../electron/main/realtime-subtitles/service';
import { TranslationError, type TranslationJob, type Translator } from '../../electron/main/realtime-subtitles/translate';

vi.mock('electron', () => ({ BrowserWindow: class {}, ipcMain: {}, session: {} }));

const limits = { minutes: 120, budget: 3, tokens: 500_000 };
const request = (more: Partial<StartRequest> = {}): StartRequest => ({
  region: 'beijing', language: 'ja', display: 'bilingual', target: 'zh-Hans', engine: 'qwen-mt-flash', scene: 'general', sentenceSilence: 800, glossary: '', limits, taskModel: null, acknowledged: true, texts: {} as never, ...more,
});
const loud = new Float32Array(9600).fill(0.1), silent = new Float32Array(9600);

class FakeSource implements PcmFrameSource {
  running = false; starts = 0; refuse: Error | null = null;
  #block: ((block: PcmBlock) => void) | null = null;
  end: (() => void) | null = null;
  options: Parameters<PcmFrameSource['start']>[0] = { excludeOwnAudio: true };
  async start(options: Parameters<PcmFrameSource['start']>[0]) {
    this.options = options;
    this.starts++;
    if (this.refuse) throw this.refuse;
    this.running = true;
    return { sampleRate: 48000, channels: 2, input: options.inputId ? { id: 'pinned-mic', label: 'Fake input' } : undefined };
  }
  async stop() { this.running = false; }
  setBlockListener(listener: ((block: PcmBlock) => void) | null) { this.#block = listener; }
  setEndListener(listener: ((reason: 'track_ended') => void) | null) { this.end = listener && (() => { this.running = false; listener('track_ended'); }); }
  play(samples = loud, input?: Float32Array, missing = 0, sequence?: number) { if (this.running) this.#block?.({ samples, input, missing, sequence, sampleRate: 48000, channels: 2 }); }
}
class FakeTask implements SpeechTask {
  frames = 0; buffered = 0; state: 'new' | 'started' | 'finished' | 'destroyed' = 'new';
  last: SpeechResult[] = [];
  constructor(readonly handlers: SpeechTaskHandlers, private readonly refuse: () => SpeechError | null) {}
  async start() { const failure = this.refuse(); if (failure) throw failure; this.state = 'started'; }
  audio = false;
  send(block: Buffer) { this.frames++; this.audio ||= block.some(x => x !== 0); }
  async finish() { this.state = 'finished'; if (this.last.length) this.handlers.onResults(this.last); this.handlers.onBilled(Math.round(this.frames / 10)); this.handlers.onEnd(null); }
  destroy() { if (this.state === 'started') { this.state = 'destroyed'; this.handlers.onEnd(new SpeechError({ code: 'network', retryable: true })); } }
  say(sentence: number, text: string, final = true, beginMs = 0, endMs = this.frames * 100) { this.handlers.onResults([{ sentence, text, final, beginMs, endMs, language: 'ja' }]); }
  lose(code: 'network' | 'balance' = 'network') { this.state = 'destroyed'; this.handlers.onEnd(new SpeechError({ code, retryable: code === 'network' })); }
}

function setup() {
  const source = new FakeSource(), tasks: FakeTask[] = [], jobs: TranslationJob[] = [], statuses: RealtimeStatus[] = [], events: CueEvent[] = [];
  const control = { declineSpeakers: false, refuse: null as SpeechError | null, translate: async (job: TranslationJob): Promise<{ text: string; usage: { input: number; output: number } | null }> => ({ text: `<${job.text}>`, usage: { input: 50, output: 10 } }) };
  const translator: Translator = { estimate: () => ({ input: 100, output: 200 }), translate: job => { jobs.push(job); return control.translate(job); } };
  const power = { start: vi.fn(() => 1), stop: vi.fn() };
  const service = new RealtimeService({
    source, createTask: (_options, handlers) => { const task = new FakeTask(handlers, () => control.declineSpeakers && _options.settings.diarization
      ? new SpeechError({ code: 'access_denied', retryable: false }, 'AccessDenied') : control.refuse); tasks.push(task); return task; }, createTranslator: () => translator,
    resolveKey: () => ({ apiKey: 'sk-secret-key', workspaceId: '' }), urls: () => ({ speech: '', translation: '' }), power,
    now: () => Date.now(), epoch: () => Date.now(), newId: () => 'session', surroundings: () => ({ connections: [], canSaveKey: true, overlay: { ...DEFAULT_OVERLAY }, preview: false, lockShortcut: null }),
    emitStatus: status => statuses.push(status), emitCues: event => events.push(event), log: () => undefined,
  });
  /** Plays for this long, a block every 100 ms. */
  const play = async (milliseconds: number, samples = loud, input?: Float32Array) => { for (let i = 0; i < milliseconds / 100; i++) { await vi.advanceTimersByTimeAsync(100); source.play(samples, input); } await vi.advanceTimersByTimeAsync(0); };
  return { service, source, tasks, jobs, statuses, events, control, power, play };
}

beforeEach(() => { vi.useFakeTimers({ now: 1_000_000 }); });
afterEach(() => { vi.useRealTimers(); });
const codeOf = async (work: Promise<unknown>) => work.then(() => null, error => error.code);

describe('independent audio inputs', () => {
  const microphone = { inputId: 'default', dual: true, confirmed: true as const };

  it('uses separate aligned clocks, device labels and cumulative bills even for overlapping sentence IDs', async () => {
    const { service, tasks, source, play, jobs } = setup();
    await service.start(request({ microphone, display: 'source' }));
    expect(source.options).toMatchObject({ inputId: 'default', dual: true });
    expect(tasks).toHaveLength(2);
    // System is silent and mic is loud. They must not contaminate each other.
    await play(1700, silent, loud);
    expect(tasks[0].audio).toBe(false);
    expect(tasks[1].audio).toBe(true);
    tasks[1].say(1, 'Input', true, 300, 1000);
    tasks[0].say(1, 'Output', true, 100, 800);
    expect(service.cues().map(c => [c.channel, c.source, c.beginMs])).toEqual([['SYS', 'Output', 200], ['MIC', 'Input', 400]]);
    expect(service.status().usage.sentSeconds).toBeCloseTo(service.status().activeMs * 2 / 1000);
    tasks[1].handlers.onBilled(1);
    tasks[0].handlers.onBilled(1);
    tasks[1].handlers.onBilled(1);
    expect(service.status().usage.billedSeconds).toBe(2);
    await service.pause();
    expect(tasks.every(t => t.state === 'finished')).toBe(true);
    const paused = service.status().usage.sentSeconds;
    await play(500, loud, loud);
    expect(service.status().usage.sentSeconds).toBe(paused);
    await service.resume(limits);
    expect(source.options.inputId).toBe('pinned-mic');
    await play(500, loud, loud);
    await service.stop();
    expect(jobs).toHaveLength(0);
    expect(source.running).toBe(false);
    expect(tasks.every(t => t.state === 'finished')).toBe(true);
  });

  it('pauses both on a missing device and does not swap to the new default', async () => {
    const { service, tasks, source, play } = setup();
    await service.start(request({ microphone }));
    await play(1000, loud, loud);
    source.play(loud, silent, 2);
    await play(500, loud, loud);
    expect(service.status()).toMatchObject({ phase: 'paused', pauseReason: 'capture', error: 'capture_ended' });
    expect(tasks).toHaveLength(2);
    expect(source.running).toBe(false);
    source.refuse = new SourceStartError('input_missing', 'missing');
    expect(await codeOf(service.resume(limits))).toBe('capture_failed');
    expect(source.options.inputId).toBe('pinned-mic');
    expect(tasks).toHaveLength(2);
    await service.stop();
  });

  it('closes the peer on a disconnect and reconnects both together', async () => {
    const { service, tasks, play } = setup();
    await service.start(request({ microphone }));
    await play(500, loud, loud);
    tasks[0].lose();
    expect(tasks[1].state).toBe('destroyed');
    await play(1800, loud, loud);
    expect(service.status()).toMatchObject({ phase: 'running', reconnects: 1 });
    expect(tasks).toHaveLength(4);
    expect(tasks[2].frames).toBe(tasks[3].frames);
    await service.stop();
  });

  it('starts just one task for the mic, and none without permission', async () => {
    const { service, tasks, source, play } = setup();
    const requestMic = request({ microphone: { ...microphone, dual: false } });
    source.refuse = new SourceStartError('input_denied', 'denied');
    expect(await codeOf(service.start(requestMic))).toBe('microphone_denied');
    expect(tasks).toHaveLength(0);
    source.refuse = null;
    await service.start(requestMic);
    expect(source.options).toMatchObject({ inputId: 'default', dual: false, excludeOwnAudio: false });
    await play(500);
    tasks[0].say(1, 'One');
    expect(service.cues()[0].channel).toBe('MIC');
    await service.stop();
  });
});

describe('attributed speech and long turns', () => {
  it('falls back once before sending sound and keeps authentication failures visible', async () => {
    const { service, tasks, control, play } = setup();
    control.declineSpeakers = true;
    await service.start(request({ diarization: true }));
    control.declineSpeakers = false;
    expect(tasks).toHaveLength(2);
    expect(tasks[0].frames).toBe(0);
    expect(service.status().speakers).toBe('unavailable');
    await play(400);
    expect(tasks[1].frames).toBeGreaterThan(0);
    await service.stop();
    control.refuse = new SpeechError({ code: 'auth', retryable: false }, 'InvalidApiKey');
    expect(await codeOf(service.start(request({ diarization: true })))).toBe('auth');
    expect(tasks).toHaveLength(3);
  });

  it('uses local names across turns, rejects a stale edit and resets identity after reconnect', async () => {
    const { service, tasks, play } = setup();
    await service.start(request({ display: 'source' }));
    const say = (sentence: number, speakerId?: string) => tasks.at(-1)!.handlers.onResults([{ sentence, speakerId, text: 'はい。', final: true, beginMs: 0, endMs: 100, language: 'ja' }]);
    await play(500);
    say(1);
    expect(service.status().speakers).toBe('unassigned');
    say(2, 'provider-id');
    expect(service.status().speakers).toBe('active');
    service.editSpeaker({ sessionId: 'session', edit: { action: 'rename', id: 1, name: '小林' } });
    service.editSpeaker({ sessionId: 'session', edit: { action: 'assign', unit: '1-1', id: 1 } });
    say(3, 'provider-id');
    expect(service.cues().map(c => c.speaker?.name)).toEqual(['小林', '小林', '小林']);
    expect(JSON.stringify(service.snapshot())).not.toContain('provider-id');
    expect(() => service.editSpeaker({ sessionId: 'old', edit: { action: 'assign', unit: '1-1', id: null } })).toThrow();
    tasks[0].lose();
    await play(1600);
    say(1, 'provider-id');
    expect(service.cues().at(-1)?.speaker).toEqual({ id: 2 });
    service.editSpeaker({ sessionId: 'session', edit: { action: 'assign', unit: '1-1', id: null } });
    expect(service.cues()[0].speaker).toBeUndefined();
    await service.stop();
  });

  it('does not batch across turns or overlaps and never asks the translator for names', async () => {
    const { service, tasks, control, jobs, play } = setup();
    const resolve: (() => void)[] = [];
    control.translate = job => new Promise(done => resolve.push(() => done({ text: job.text, usage: { input: 1, output: 1 } })));
    await service.start(request());
    await play(2500);
    for (let i = 1; i <= 5; i++) tasks[0].handlers.onResults([{ final: true, sentence: i, text: i + '。', language: 'ja', speakerId: i < 4 ? 'Alice' : 'Bob', beginMs: 300 * i, endMs: 300 * i + (i === 4 ? 400 : 200) }]);
    for (let i = 0; i < 5; i++) { resolve[i](); await play(100); }
    expect(jobs.map(j => j.text)).toEqual(['1。', '2。', '3。', '4。', '5。']);
    expect(JSON.stringify(jobs)).not.toContain('Alice');
    await service.stop();
  });

  it('translates each long final part once, never overwrites history with a draft, and can keep the original', async () => {
    for (const smartSplit of [true, false]) {
      const { service, tasks, jobs, play } = setup();
      await service.start(request({ smartSplit }));
      await play(10_000);
      const text = '前の人を追いかけよう。先に進んでください。';
      tasks[0].say(1, text, true, 0, 9600);
      tasks[0].say(1, text, true, 0, 9600);
      await play(500);
      expect(jobs.map(j => j.text).join('')).toBe(text);
      expect(jobs.length).toBe(smartSplit ? 2 : 1);
      expect(service.cues().every(c => c.translation?.state === 'done')).toBe(true);
      await service.stop();
    }
  });
});

describe('adaptive mixed-audio endpoints', () => {
  it('reports latency from the captured audio even if a set of blocks arrives at once', async () => {
    const { service, source, tasks } = setup();
    await service.start(request({ display: 'source' }));
    const block = (sequence: number) => source.play(loud, undefined, 0, sequence);
    await vi.advanceTimersByTimeAsync(300);
    block(0);
    await vi.advanceTimersByTimeAsync(100);
    block(1);
    await vi.advanceTimersByTimeAsync(600);
    for (const index of [2, 3, 3, 4, 5, 6, 7]) block(index);
    expect(tasks[0].frames).toBe(7);
    tasks[0].say(1, 'こちらです。', true, 0, 600);
    expect(service.cues()[0]).toMatchObject({ beginMs: 200, endMs: 800 });
    expect(service.status()).toMatchObject({ lostMs: 0, latency: { speechMs: 200 } });
    await vi.advanceTimersByTimeAsync(300);
    block(9);
    block(10);
    expect(service.status().lostMs).toBe(100);
    expect(tasks[0].frames).toBe(9);
    await service.stop();
  });

  it('settles at a relative dip and transfers every frame once without waiting for another sentence', async () => {
    const { service, source, tasks, jobs, play } = setup();
    await service.start(request({ smartSplit: true, sentenceSilence: 500 }));
    await play(3700);
    const first = tasks[0];
    first.say(1, 'それから先はどうするの', false, 300);
    first.last = [{ sentence: 1, beginMs: 300, endMs: 3600, text: 'それから先はどうするの？', final: true, language: 'ja' }];
    await play(200, new Float32Array(9600).fill(.015));
    await play(200);
    expect(tasks.length).toBe(2);
    expect(source.starts).toBe(1);
    expect(tasks[0].state).toBe('finished');
    expect(service.status().latency.earlyEnds).toBe(1);
    expect(service.status().reconnects).toBe(0);
    expect(tasks[0].frames + tasks[1].frames).toBe(40);
    expect(jobs.map(job => job.text)).toEqual(['それから先はどうするの？']);
    tasks[1].say(1, 'わからない。', true, 0, 200);
    await play(200);
    expect(service.cues().map(c => c.id)).toEqual(['1-1', '2-1']);
    expect(service.cues()[1].beginMs).toBeGreaterThanOrEqual(service.cues()[0].endMs!);
    await service.stop();
    expect(source.running).toBe(false);
  });
  it('allows a short reply over quiet music only after a sustained deep dip in fast mode', async () => {
    for (const sentenceSilence of [500, 800] as const) {
      const { service, tasks, play } = setup();
      await service.start(request({ sentenceSilence }));
      await play(1900);
      tasks[0].say(1, 'こっちに来て', false, 100);
      const bgm = new Float32Array(9600).fill(.01);
      await play(200, bgm);
      expect(tasks).toHaveLength(1);
      await play(300, bgm);
      expect(tasks).toHaveLength(sentenceSilence === 500 ? 2 : 1);
      await service.stop();
    }
  });

  it('keeps the start of one long pending sentence when the recognizer slides its window', async () => {
    const { service, tasks, play } = setup();
    await service.start(request({ sentenceSilence: 500 }));
    await play(1600);
    tasks[0].say(1, 'ちょっと待って', false, 100);
    await play(1600);
    tasks[0].say(1, 'どうするの', false, 2800);
    await play(400, new Float32Array(9600).fill(.03));
    expect(tasks).toHaveLength(2);
    await service.stop();
  });

  it('does not cut a steady signal, labels, digital silence, disabled splitting or slow speech', async () => {
    for (const more of [{ smartSplit: false }, { sentenceSilence: 1200 as const }, { diarization: true }, {}]) {
      const { service, tasks, play } = setup();
      await service.start(request({ sentenceSilence: 500, ...more }));
      await play(1200);
      if (more.diarization) tasks[0].handlers.onResults([{ sentence: 1, beginMs: 0, endMs: 900, final: true, text: 'はい', speakerId: 'a', language: 'ja' }]);
      await play(6500);
      tasks[0].say(2, 'まだ話しています', false, 1100);
      await play(300);
      await play(300, Object.keys(more).length ? new Float32Array(9600).fill(.015) : silent);
      expect(tasks).toHaveLength(1);
      await service.stop();
    }
  });
});

describe('live translation drafts', () => {
  it('is opt-in, rate-limits updates, and only exports the final translation', async () => {
    const { service, tasks, jobs, play } = setup();
    await service.start(request({ pretranslate: true, glossary: '勇者=勇者' }));
    tasks[0].say(1, '勇者が', false);
    await play(100);
    expect(service.recent(1)[0].draft?.text).toBe('<勇者が>');
    expect(jobs[0].terms).toEqual([{ source: '勇者', target: '勇者' }]);
    expect(exportSubtitles(service.recent(1), 'target', 'srt').text).toBe('');
    tasks[0].say(1, '勇者が到着した', false);
    await play(800);
    expect(jobs).toHaveLength(1);
    expect(service.cues()[0].draft?.text).toBe('<勇者が>');
    tasks[0].say(1, '勇者が到着したよ', false);
    await play(100);
    expect(jobs).toHaveLength(2);
    tasks[0].say(1, '勇者が到着したよ。', false);
    expect(service.cues()[0].draft?.text).toBe('<勇者が到着したよ>');
    tasks[0].say(1, '勇者が到着したよ。');
    await play(100);
    expect(service.cues()[0].draft).toBeUndefined();
    expect(exportSubtitles(service.recent(1), 'target', 'srt').text).toContain('<勇者が到着したよ。>');
    expect(service.status().usage).toMatchObject({ requests: 3, inputTokens: 150, outputTokens: 30 });
    await service.stop();
  });

  it('reserves a slot for finals and accounts for late drafts without publishing them', async () => {
    const { service, tasks, control, play } = setup();
    await service.start(request({ pretranslate: true }));
    let finish!: () => void;
    control.translate = () => new Promise(resolve => { finish = () => resolve({ text: 'old', usage: { input: 19, output: 2 } }); });
    tasks[0].say(1, '好きです', false);
    control.translate = async () => ({ text: 'final', usage: { input: 12, output: 3 } });
    tasks[0].say(1, '好きじゃない');
    await play(100);
    expect(service.cues()[0].translation?.text).toBe('final');
    finish();
    await play(100);
    expect(service.cues()[0].draft).toBeUndefined();
    expect(service.cues()[0].translation?.text).toBe('final');
    expect(service.status().usage).toMatchObject({ requests: 2, inputTokens: 31, outputTokens: 5 });
    await service.stop();
  });

  it('withdraws drafts on corrections and stops sending when showing original or paused', async () => {
    const { service, tasks, jobs, play } = setup();
    await service.start(request({ pretranslate: true }));
    tasks[0].say(1, 'みんな待って', false);
    await play(100);
    tasks[0].say(1, '君たち', false);
    expect(service.cues()[0].draft).toBeUndefined();
    service.setDisplay('source');
    await play(900);
    tasks[0].say(1, '君たちはどこ', false);
    expect(jobs).toHaveLength(1);
    service.setDisplay('target');
    tasks[0].say(1, '君たちはどこへ', false);
    await play(100);
    expect(service.cues()[0].draft).toBeDefined();
    await service.pause();
    expect(service.cues()[0].draft).toBeUndefined();
    expect(jobs).toHaveLength(2);
    await service.stop();
  });

  it('refreshes a draft superseded during translation once at the normal rate, unless paused', async () => {
    for (const pause of [false, true]) {
      const { service, tasks, jobs, play, control } = setup();
      await service.start(request({ pretranslate: true }));
      const normal = control.translate;
      let done!: () => void;
      control.translate = () => new Promise(resolve => { done = () => resolve({ text: 'stale', usage: null }); });
      tasks[0].say(1, '早くこれの', false);
      await play(400);
      tasks[0].say(1, '早く！これ何？', false);
      control.translate = normal;
      done();
      await play(300);
      expect(service.cues()[0].draft).toBeUndefined();
      expect(jobs).toHaveLength(1);
      if (pause) await service.pause();
      await play(1500);
      expect(jobs).toHaveLength(pause ? 1 : 2);
      expect(service.cues()[0].draft?.text).toBe(pause ? undefined : '<早く！これ何？>');
      await service.stop();
    }
  });

  it('holds ambiguous kana and dangling fragments until there is enough context or a final', async () => {
    const { service, tasks, jobs, play } = setup();
    await service.start(request({ pretranslate: true }));
    for (const fragment of ['い', 'いたい', '話を聞いちゃっ', '点数は1.']) {
      tasks[0].say(1, fragment, false);
      await play(850);
    }
    expect(jobs).toHaveLength(0);
    tasks[0].say(1, '痛いです、待って。');
    await play(200);
    expect(jobs.map(j => j.text)).toEqual(['痛いです、待って。']);
    await service.stop();
  });

  it('skips unaffordable drafts and keeps the final-only default', async () => {
    for (const more of [{}, { pretranslate: true, engine: 'task-model' as const, taskModel: {} as never, limits: { ...limits, tokens: 100 } }]) {
      const { service, tasks, jobs, play } = setup();
      await service.start(request(more));
      tasks[0].say(1, 'おはようございます', false);
      await play(1000);
      expect(jobs).toHaveLength(0);
      expect(service.status().phase).toBe('running');
      await service.stop();
    }
  });
});

describe('realtime subtitles session', () => {
  it('goes from sound to a sentence and its translation', async () => {
    const { service, tasks, jobs, play, events, power } = setup();
    await service.start(request({ glossary: 'ぺこら=佩克拉' }));
    expect(service.status()).toMatchObject({ phase: 'running', session: { engine: 'qwen-mt-flash' } });
    await play(2000);
    expect(tasks[0].frames).toBeGreaterThanOrEqual(19);
    tasks[0].say(1, 'ぺこ', false);
    expect(service.cues()[0]).toMatchObject({ status: 'partial', translation: null });
    tasks[0].say(1, 'ぺこらが来た。');
    tasks[0].say(1, 'ぺこらが来た。');
    await play(200);
    expect(jobs).toEqual([{ text: 'ぺこらが来た。', terms: [{ source: 'ぺこら', target: '佩克拉' }], before: [] }]);
    expect(service.cues()).toMatchObject([{ source: 'ぺこらが来た。', status: 'final', translation: { state: 'done', text: '<ぺこらが来た。>' } }]);
    expect(events.map(event => event.sequence)).toEqual(events.map((_, index) => index + 1));
    expect(service.status().usage).toMatchObject({ requests: 1, inputTokens: 50, outputTokens: 10 });
    expect(service.status().latency.speechMs).not.toBeNull();
    await service.stop();
    expect(service.status()).toMatchObject({ phase: 'idle', session: { id: 'session' } });
    expect(service.cues()).toHaveLength(1);
    expect(power.stop).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when the sound is refused, and nothing without a key', async () => {
    const { service, source, tasks } = setup();
    source.refuse = new SourceStartError('permission_denied', 'no');
    expect(await codeOf(service.start(request()))).toBe('permission_denied');
    expect(tasks).toHaveLength(0);
    expect(service.status()).toMatchObject({ phase: 'idle', error: 'permission_denied', session: null });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(source.starts).toBe(1);
    expect(await codeOf(service.start(request({ glossary: 'a=b\na=c' })))).toBe('glossary_conflict');
    expect(await codeOf(service.start(request({ engine: 'task-model' })))).toBe('task_model_missing');
  });

  it('gives up at once on a refused key and stops capturing', async () => {
    const { service, source, tasks, control } = setup();
    control.refuse = new SpeechError({ code: 'auth', retryable: false });
    expect(await codeOf(service.start(request()))).toBe('auth');
    expect(tasks).toHaveLength(1);
    expect(source.running).toBe(false);
  });

  it('asks for no translation in the original-only mode, and only for new sentences after it', async () => {
    const { service, tasks, jobs, play } = setup();
    await service.start(request({ display: 'source' }));
    await play(1000);
    tasks[0].say(1, 'ひとつ。');
    await play(1000);
    expect(jobs).toHaveLength(0);
    service.setDisplay('bilingual');
    expect(service.status().untranslated).toBe(1);
    tasks[0].say(2, 'ふたつ。');
    await play(100);
    expect(jobs.map(job => job.text)).toEqual(['ふたつ。']);
    service.setDisplay('target');
    service.setDisplay('bilingual');
    await play(100);
    expect(jobs).toHaveLength(1);
    expect(service.translate(null)).toBe(1);
    await play(100);
    expect(jobs.map(job => job.text)).toEqual(['ふたつ。', 'ひとつ。']);
    expect(service.status().untranslated).toBe(0);
    expect(() => service.translate(null)).toThrow();
  });

  it('never retries or starts explicit translation in a running source-only session', async () => {
    const { service, tasks, control, jobs, play } = setup();
    control.translate = async () => { throw new TranslationError('network', 'none', true); };
    await service.start(request({ pretranslate: true }));
    await play(1000);
    tasks[0].say(1, '出発します。');
    await play(100);
    expect(jobs).toHaveLength(1);
    service.setDisplay('source');
    tasks[0].say(2, 'もう一度');
    expect(() => service.translate(null)).toThrow();
    await play(5000);
    expect(jobs).toHaveLength(1);
    expect(service.status().usage.inputTokens).toBe(0);
    await service.stop();
  });

  it('captures nothing while paused, and goes on with time that kept running', async () => {
    const { service, source, tasks, jobs, play } = setup();
    await service.start(request());
    await play(3000);
    tasks[0].last = [{ sentence: 1, text: '途中。', final: true, beginMs: 0, endMs: 2900, language: 'ja' }];
    await service.pause();
    expect(service.status()).toMatchObject({ phase: 'paused', pauseReason: 'user' });
    expect(source.running).toBe(false);
    // What came in after the pause is kept, and not translated.
    expect(service.cues()).toMatchObject([{ source: '途中。', translation: null }]);
    const sent = tasks[0].frames;
    await play(60_000);
    expect(tasks[0].frames).toBe(sent);
    expect(tasks).toHaveLength(1);
    await service.resume(limits);
    await play(2000);
    tasks[1].say(1, '続き。', true, 500, 1500);
    await play(100);
    const [first, second] = service.cues();
    expect(first.endMs).toBeLessThan(3100);
    expect(second.beginMs).toBeGreaterThan(63_000);
    expect(second.id).not.toBe(first.id);
    expect(jobs.map(job => job.text)).toEqual(['続き。']);
    expect(service.status().lostMs).toBe(0);
  });

  it('reconnects with a new task, keeps the open sentence as cut off, and gives up after five tries', async () => {
    const { service, source, tasks, play, control } = setup();
    await service.start(request());
    await play(2000);
    tasks[0].say(1, 'これは', false);
    tasks[0].lose();
    expect(service.status()).toMatchObject({ phase: 'reconnecting', reconnects: 1 });
    expect(service.cues()).toMatchObject([{ status: 'interrupted', translation: null }]);
    await play(1500);
    expect(service.status().phase).toBe('running');
    // The sound of the gap was kept and sent.
    expect(tasks[1].frames).toBeGreaterThanOrEqual(13);
    tasks[1].say(1, 'これは箱です。', true, 0, 800);
    tasks[0].say(1, '遅い。');
    await play(100);
    expect(service.cues().map(cue => cue.source)).toEqual(['これは', 'これは箱です。']);
    expect(service.cues()[1].beginMs).toBeGreaterThanOrEqual(1900);
    control.refuse = new SpeechError({ code: 'network', retryable: true });
    tasks[1].lose();
    await play(60_000);
    expect(service.status()).toMatchObject({ phase: 'paused', pauseReason: 'connection', error: 'network' });
    expect(tasks.length).toBeLessThanOrEqual(7);
    expect(source.running).toBe(false);
    expect(service.status().lostMs).toBeGreaterThan(1000);
    const made = tasks.length;
    await play(120_000);
    expect(tasks).toHaveLength(made);
  });

  it('does not try again when the account has no money left', async () => {
    const { service, tasks, play } = setup();
    await service.start(request());
    await play(1000);
    tasks[0].lose('balance');
    await play(30_000);
    expect(tasks).toHaveLength(1);
    expect(service.status()).toMatchObject({ phase: 'paused', error: 'balance' });
  });

  it('pauses before the budget is exceeded, also when the outcome is unknown, and goes on with a higher one', async () => {
    const { service, tasks, play } = setup();
    // 400 seconds of sound.
    await service.start(request({ display: 'source', limits: { ...limits, budget: 0.1 } }));
    for (let i = 0; i < 390; i++) await play(1000);
    expect(service.status().phase).toBe('running');
    await play(20_000);
    expect(service.status()).toMatchObject({ phase: 'paused', pauseReason: 'budget', error: 'budget_reached' });
    const { confirmed, pending, unknown } = service.status().usage.cost;
    expect(confirmed + pending + unknown).toBeLessThanOrEqual(0.1 + 1e-9);
    const sent = tasks.reduce((sum, task) => sum + task.frames, 0);
    await play(5000);
    expect(tasks.reduce((sum, task) => sum + task.frames, 0)).toBe(sent);
    expect(await codeOf(service.resume({ ...limits, budget: 0.1 }))).toBe('budget_reached');
    await service.resume({ ...limits, budget: 0.2 });
    await play(1000);
    expect(service.status()).toMatchObject({ phase: 'running', error: null });
  });

  it('pauses at its time limit', async () => {
    const { service, play } = setup();
    await service.start(request({ limits: { ...limits, minutes: 1 } }));
    await play(61_000);
    expect(service.status()).toMatchObject({ phase: 'paused', pauseReason: 'duration' });
    expect(service.status().activeMs).toBeLessThanOrEqual(60_100);
    expect(await codeOf(service.resume({ ...limits, minutes: 1 }))).toBe('duration_reached');
  });

  it('closes the task in silence and keeps the beginning of the next sound', async () => {
    const { service, tasks, play } = setup();
    await service.start(request());
    await play(2000);
    await play(29_000, silent);
    expect(tasks[0].state).toBe('started');
    await play(3000, silent);
    expect(tasks[0].state).toBe('finished');
    expect(service.status()).toMatchObject({ phase: 'running', standby: true });
    await play(600_000, silent);
    expect(tasks).toHaveLength(1);
    await play(300);
    expect(tasks).toHaveLength(2);
    // Half a second from before it goes along.
    expect(tasks[1].frames).toBeGreaterThanOrEqual(6);
    expect(service.status()).toMatchObject({ standby: false, lostMs: 0 });
    tasks[1].say(1, 'ただいま。', true, 500, 700);
    expect(service.cues()[0].beginMs).toBeGreaterThan(630_000);
  });

  it('stops for good: nothing is sent, asked for or written afterwards', async () => {
    const { service, source, tasks, jobs, control, play, events } = setup();
    let answer = (_text: string) => {};
    control.translate = () => new Promise(resolve => { answer = text => resolve({ text, usage: null }); });
    await service.start(request());
    await play(1000);
    tasks[0].say(1, 'ひとつ。');
    await play(100);
    const stopping = service.stop();
    expect(service.stop()).toBe(stopping);
    expect(service.status().phase).toBe('stopping');
    await vi.advanceTimersByTimeAsync(1000);
    answer('一。');
    await stopping;
    expect(source.running).toBe(false);
    expect(service.cues()[0].translation).toMatchObject({ state: 'done', text: '一。' });
    const count = events.length;
    tasks[0].say(2, 'ふたつ。');
    await play(60_000);
    expect(jobs).toHaveLength(1);
    expect(tasks).toHaveLength(1);
    expect(events).toHaveLength(count);
  });

  it('can be cancelled while it starts and used again', async () => {
    const { service, source, tasks } = setup();
    let open = () => {};
    source.start = async () => { source.starts++; await new Promise<void>(resolve => { open = resolve; }); source.running = true; return { sampleRate: 48000, channels: 2 }; };
    const starting = service.start(request());
    await vi.advanceTimersByTimeAsync(10);
    await service.stop();
    open();
    await starting;
    expect(service.status()).toMatchObject({ phase: 'idle', session: null });
    expect(tasks).toHaveLength(0);
    expect(await codeOf(Promise.all([service.start(request()), service.start(request())]))).toBe('busy');
  });

  it('keeps listening when translation fails, and tries again when asked', async () => {
    const { service, tasks, jobs, control, play } = setup();
    control.translate = async () => { throw new TranslationError('auth', 'none'); };
    await service.start(request());
    await play(1000);
    tasks[0].say(1, 'ひとつ。');
    await play(200);
    tasks[0].say(2, 'ふたつ。');
    await play(200);
    expect(jobs).toHaveLength(1);
    expect(service.status()).toMatchObject({ phase: 'running', translationError: 'auth', untranslated: 2 });
    expect(service.cues()).toMatchObject([{ translation: { state: 'failed', error: 'auth' } }, { translation: { state: 'skipped', error: 'auth' } }]);
    control.translate = async job => ({ text: job.text, usage: { input: 1, output: 1 } });
    expect(service.translate(null)).toBe(2);
    await play(300);
    expect(service.status()).toMatchObject({ translationError: null, untranslated: 0 });
  });

  it('merges short sentences only when they wait, and leaves the oldest out when far behind', async () => {
    const { service, tasks, jobs, control, play } = setup();
    const answers: (() => void)[] = [];
    control.translate = job => new Promise(resolve => answers.push(() => resolve({ text: `<${job.text}>`, usage: { input: 1, output: 1 } })));
    await service.start(request({ diarization: false }));
    await play(2000);
    for (let i = 1; i <= 5; i++) tasks[0].say(i, `${'一二三四五'[i - 1]}。`, true, i * 300, i * 300 + 200);
    expect(jobs.map(job => job.text)).toEqual(['一。', '二。']);
    // The second answer comes first and goes to its own sentence.
    answers[1]();
    await play(100);
    expect(service.cues()[1].translation).toMatchObject({ state: 'done', text: '<二。>' });
    expect(service.cues()[0].translation).toMatchObject({ state: 'running' });
    expect(jobs[2].text).toBe('三。四。五。');
    expect(jobs[2].before).toEqual([{ source: '二。', target: '<二。>' }]);
    expect(service.cues().slice(2).map(cue => cue.unit)).toEqual(['1-3', '1-3', '1-3']);
    for (let i = 6; i <= 25; i++) tasks[0].say(i, `長い文ですから一緒にはできませんね、これは${i}番目の文章でした。次は何が来るのでしょうか、楽しみですね。`, true, i * 300, i * 300 + 200);
    const states = service.cues().map(cue => cue.translation?.state);
    expect(states.filter(state => state === 'skipped')).toHaveLength(8);
    expect(states[5]).toBe('skipped');
    expect(states.at(-1)).toBe('waiting');
  });

  it('brings the capture back when its track ends, and pauses when it cannot', async () => {
    const { service, source, play } = setup();
    await service.start(request());
    await play(500);
    source.end!();
    await vi.advanceTimersByTimeAsync(600);
    expect(source.running).toBe(true);
    source.refuse = new Error('gone');
    source.end!();
    await vi.advanceTimersByTimeAsync(5000);
    expect(service.status()).toMatchObject({ phase: 'paused', pauseReason: 'capture', error: 'capture_ended' });
  });

  it('pauses for sleep without coming back by itself, and shuts down at once', async () => {
    const { service, source, tasks, play } = setup();
    await service.start(request());
    await play(500);
    await service.pause('sleep');
    await play(60_000);
    expect(service.status()).toMatchObject({ phase: 'paused', pauseReason: 'sleep' });
    await service.resume(limits);
    await service.shutdown();
    expect(source.running).toBe(false);
    expect(tasks.at(-1)!.state).toBe('destroyed');
  });

  it('starts the next session without anything of the last one', async () => {
    const { service, tasks, play } = setup();
    await service.start(request());
    await play(1000);
    tasks[0].say(1, '前回。');
    await play(100);
    await service.stop();
    await service.start(request());
    expect(service.cues()).toEqual([]);
    expect(service.status().usage).toMatchObject({ sentSeconds: 0, requests: 0 });
    tasks[0].say(2, '古い。');
    expect(service.cues()).toEqual([]);
    expect(JSON.stringify(service.snapshot())).not.toContain('sk-secret-key');
  });
});
