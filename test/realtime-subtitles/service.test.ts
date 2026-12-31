import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  async start() { this.starts++; if (this.refuse) throw this.refuse; this.running = true; return { sampleRate: 48000, channels: 2 }; }
  async stop() { this.running = false; }
  setBlockListener(listener: ((block: PcmBlock) => void) | null) { this.#block = listener; }
  setEndListener(listener: ((reason: 'track_ended') => void) | null) { this.end = listener && (() => { this.running = false; listener('track_ended'); }); }
  play(samples = loud) { if (this.running) this.#block?.({ samples, sampleRate: 48000, channels: 2 }); }
}
class FakeTask implements SpeechTask {
  frames = 0; buffered = 0; state: 'new' | 'started' | 'finished' | 'destroyed' = 'new';
  last: SpeechResult[] = [];
  constructor(readonly handlers: SpeechTaskHandlers, private readonly refuse: () => SpeechError | null) {}
  async start() { const failure = this.refuse(); if (failure) throw failure; this.state = 'started'; }
  send() { this.frames++; }
  async finish() { this.state = 'finished'; if (this.last.length) this.handlers.onResults(this.last); this.handlers.onBilled(Math.round(this.frames / 10)); this.handlers.onEnd(null); }
  destroy() { if (this.state === 'started') { this.state = 'destroyed'; this.handlers.onEnd(new SpeechError({ code: 'network', retryable: true })); } }
  say(sentence: number, text: string, final = true, beginMs = 0, endMs = this.frames * 100) { this.handlers.onResults([{ sentence, text, final, beginMs, endMs, language: 'ja' }]); }
  lose(code: 'network' | 'balance' = 'network') { this.state = 'destroyed'; this.handlers.onEnd(new SpeechError({ code, retryable: code === 'network' })); }
}

function setup() {
  const source = new FakeSource(), tasks: FakeTask[] = [], jobs: TranslationJob[] = [], statuses: RealtimeStatus[] = [], events: CueEvent[] = [];
  const control = { refuse: null as SpeechError | null, translate: async (job: TranslationJob): Promise<{ text: string; usage: { input: number; output: number } | null }> => ({ text: `<${job.text}>`, usage: { input: 50, output: 10 } }) };
  const translator: Translator = { estimate: () => ({ input: 100, output: 200 }), translate: job => { jobs.push(job); return control.translate(job); } };
  const power = { start: vi.fn(() => 1), stop: vi.fn() };
  const service = new RealtimeService({
    source, createTask: (_options, handlers) => { const task = new FakeTask(handlers, () => control.refuse); tasks.push(task); return task; }, createTranslator: () => translator,
    resolveKey: () => ({ apiKey: 'sk-secret-key', workspaceId: '' }), urls: () => ({ speech: '', translation: '' }), power,
    now: () => Date.now(), epoch: () => Date.now(), newId: () => 'session', surroundings: () => ({ connections: [], canSaveKey: true, overlay: { ...DEFAULT_OVERLAY }, preview: false, lockShortcut: null }),
    emitStatus: status => statuses.push(status), emitCues: event => events.push(event), log: () => undefined,
  });
  /** Plays for this long, a block every 100 ms. */
  const play = async (milliseconds: number, samples = loud) => { for (let i = 0; i < milliseconds / 100; i++) { await vi.advanceTimersByTimeAsync(100); source.play(samples); } await vi.advanceTimersByTimeAsync(0); };
  return { service, source, tasks, jobs, statuses, events, control, power, play };
}

beforeEach(() => { vi.useFakeTimers({ now: 1_000_000 }); });
afterEach(() => { vi.useRealTimers(); });
const codeOf = async (work: Promise<unknown>) => work.then(() => null, error => error.code);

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
    await service.start(request());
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
