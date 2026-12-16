// Evidence for the Japanese/ASMR mode on real audio: what a new transcription gained or lost against an older one,
// and why a stretch still has no subtitle. Steps: docs/features/studio-japanese-asmr/real-media-test.md. Product code never imports this.
import { readFile } from 'node:fs/promises';
import { scanJapaneseAsmrTiming } from '../../electron/main/subtitle-studio/transcription/native/japanese-asmr-segmentation';

export interface Cue { startMs: number; endMs: number; text: string }
export interface Span { startMs: number; endMs: number }
/** A cue counts as new or lost when the other file covers less than this share of it. */
const COVERED_SHARE = 0.2;
const LONG_GAP_MS = 3_000;

export function parseSrt(content: string): Cue[] {
  return content.replace(/^﻿/u, '').replace(/\r\n?/gu, '\n').split(/\n{2,}/u).flatMap(block => {
    const lines = block.split('\n');
    const at = lines.findIndex(line => line.includes('-->'));
    if (at < 0) return [];
    const [startMs, endMs] = lines[at]!.split('-->').map(value => parseTime(value.trim().split(/\s/u)[0]!));
    return [{ startMs: startMs!, endMs: endMs!, text: lines.slice(at + 1).join(' ').trim() }];
  }).sort((left, right) => left.startMs - right.startMs);
}

/** `1:02:03,456`, `02:03.4`, `123.4` or `123`. */
export function parseTime(value: string): number {
  const match = /^(?:(?:(\d+):)?(\d+):)?(\d+)(?:[.,](\d{1,3}))?$/u.exec(value.trim());
  if (!match) throw new Error(`Invalid time: ${value}`);
  const [, hours = '0', minutes = '0', seconds, fraction = ''] = match;
  return (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000 + Number(fraction.padEnd(3, '0'));
}

/** One `start - end` range per line; anything after it, and lines starting with `#`, is a note. */
export function parseRanges(content: string): Span[] {
  return content.replace(/^﻿/u, '').split(/\r?\n/u).map(line => line.trim()).filter(line => line && !line.startsWith('#')).map(line => {
    const match = /^([\d:.,]+)\s*[-–~]\s*([\d:.,]+)/u.exec(line);
    if (!match) throw new Error(`Invalid range: ${line}`);
    const range = { startMs: parseTime(match[1]!), endMs: parseTime(match[2]!) };
    if (range.endMs <= range.startMs) throw new Error(`Invalid range: ${line}`);
    return range;
  });
}

export function compareTranscripts(before: readonly Cue[], after: readonly Cue[], missing: readonly Span[]) {
  return {
    before: summary(before), after: summary(after),
    added: after.filter(cue => coveredMs(cue, before) < COVERED_SHARE * (cue.endMs - cue.startMs)),
    lost: before.filter(cue => coveredMs(cue, after) < COVERED_SHARE * (cue.endMs - cue.startMs)),
    missing: missing.map(range => ({ ...range, coveredMs: coveredMs(range, after), cues: after.filter(cue => overlapMs(cue, range) > 0) })),
    longCues: after.filter(cue => cue.endMs - cue.startMs > 12_000),
  };
}

export function renderComparison(result: ReturnType<typeof compareTranscripts>): string {
  const cueLines = (cues: readonly Cue[]) => cues.length ? cues.map(cue => `- ${time(cue.startMs)} – ${time(cue.endMs)} ${cue.text}`) : ['- 无'];
  const row = (label: string, pick: (value: ReturnType<typeof summary>) => string | number) => `| ${label} | ${pick(result.before)} | ${pick(result.after)} |`;
  return ['# 日语 / ASMR 前后对照', '', '| 指标 | 改动前 | 改动后 |', '| --- | --- | --- |',
    row('字幕条数', value => value.cues), row('有字幕的时长（秒）', value => Math.round(value.coveredMs / 1000)),
    row(`超过 ${LONG_GAP_MS / 1000} 秒的空隙数`, value => value.longGaps), '',
    '## 已知漏掉的时间段', '', ...(result.missing.length ? result.missing.map(range => `- ${time(range.startMs)} – ${time(range.endMs)}：覆盖 ${
      Math.round(100 * range.coveredMs / (range.endMs - range.startMs))}% ${range.cues.map(cue => cue.text).join(' / ') || '（仍没有字幕）'}`) : ['- 未提供']), '',
    `## 新增字幕（${result.added.length}）`, '', '逐条听原声，标注：正确 / 文字有误 / 不该有', '', ...cueLines(result.added), '',
    `## 丢失字幕（${result.lost.length}）`, '', '理想情况下为空；逐条听原声确认是不是退步', '', ...cueLines(result.lost), '',
    `## 超过 12 秒的字幕（${result.longCues.length}）`, '', ...cueLines(result.longCues), ''].join('\n');
}

/** Runs the real timing stage and reports, per range, how strongly the model heard speech before and after amplification. */
export async function probeTiming(input: { samples: Int16Array; ranges: readonly Span[]; infer: (samples: Float32Array) => Promise<Float32Array> }) {
  const heard = input.ranges.map(() => ({ original: 0, amplified: undefined as number | undefined }));
  const seen = new Set<number>();
  let windowStart = 0;
  const plan = await scanJapaneseAsmrTiming({ totalFrames: input.samples.length, signal: new AbortController().signal, progress: () => undefined,
    read: async (start, end) => { windowStart = start; return Float32Array.from(input.samples.subarray(start, end), sample => sample / 32768); },
    infer: async samples => {
      const probabilities = await input.infer(samples);
      const pass = seen.has(windowStart) ? 'amplified' : 'original';
      seen.add(windowStart);
      input.ranges.forEach((range, index) => {
        for (let frame = 0; frame < probabilities.length; frame++) {
          const at = windowStart / 16 + frame * 20;
          if (at >= range.startMs && at < range.endMs) heard[index]![pass] = Math.max(heard[index]![pass] ?? 0, probabilities[frame]!);
        }
      });
      return probabilities;
    } });
  const intervals = plan.intervals.map(interval => ({ startMs: interval.startFrame / 16, endMs: interval.endFrame / 16, evidence: interval.evidence }));
  return { intervals, ranges: input.ranges.map((range, index) => ({ ...range, ...heard[index]!, intervals: intervals.filter(interval => overlapMs(interval, range) > 0) })) };
}

export function renderProbe(result: Awaited<ReturnType<typeof probeTiming>>): string {
  const count = (evidence: string) => result.intervals.filter(interval => interval.evidence === evidence).length;
  return ['# 打轴诊断', '', `主检测区间 ${count('detected')} 个，超长语音切出 ${count('long_speech')} 段，二次检测候选 ${count('possible')} 个。`, '',
    '| 时间段 | 原音量最高概率 | 放大后最高概率 | 送去识别的区间 |', '| --- | --- | --- | --- |',
    ...result.ranges.map(range => `| ${time(range.startMs)} – ${time(range.endMs)} | ${range.original.toFixed(3)} | ${range.amplified?.toFixed(3) ?? '未放大'} | ${
      range.intervals.map(interval => `${time(interval.startMs)} – ${time(interval.endMs)} ${interval.evidence}`).join('<br>') || '无'} |`), ''].join('\n');
}

/** 16 kHz mono PCM16 only, as the app's own media step produces. */
export async function readPcm16Wav(file: string): Promise<Int16Array> {
  const bytes = await readFile(file);
  if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WAVE') throw new Error('Not a WAV file.');
  let valid = false;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const id = bytes.toString('latin1', offset, offset + 4), size = bytes.readUInt32LE(offset + 4), data = offset + 8;
    if (id === 'fmt ') valid = bytes.readUInt16LE(data) === 1 && bytes.readUInt16LE(data + 2) === 1 && bytes.readUInt32LE(data + 4) === 16_000 && bytes.readUInt16LE(data + 14) === 16;
    if (id === 'data') {
      if (!valid) throw new Error('The WAV must be 16 kHz mono PCM16.');
      const count = Math.floor(Math.min(size, bytes.length - data) / 2);
      return Int16Array.from({ length: count }, (_, index) => bytes.readInt16LE(data + index * 2));
    }
    offset = data + size + size % 2;
  }
  throw new Error('The WAV has no audio data.');
}

function summary(cues: readonly Cue[]) {
  return { cues: cues.length, coveredMs: merge(cues).reduce((sum, span) => sum + span.endMs - span.startMs, 0),
    longGaps: merge(cues).filter((span, index, spans) => index > 0 && span.startMs - spans[index - 1]!.endMs > LONG_GAP_MS).length };
}
function merge(spans: readonly Span[]): Span[] {
  const merged: Span[] = [];
  for (const { startMs, endMs } of [...spans].sort((left, right) => left.startMs - right.startMs)) {
    const last = merged.at(-1);
    if (last && startMs <= last.endMs) last.endMs = Math.max(last.endMs, endMs); else merged.push({ startMs, endMs });
  }
  return merged;
}
const overlapMs = (left: Span, right: Span) => Math.max(0, Math.min(left.endMs, right.endMs) - Math.max(left.startMs, right.startMs));
const coveredMs = (span: Span, others: readonly Span[]) => merge(others).reduce((sum, other) => sum + overlapMs(span, other), 0);
function time(ms: number) {
  const pad = (value: number, size = 2) => String(value).padStart(size, '0'), whole = Math.round(ms);
  return `${pad(Math.floor(whole / 3_600_000))}:${pad(Math.floor(whole / 60_000) % 60)}:${pad(Math.floor(whole / 1000) % 60)}.${pad(whole % 1000, 3)}`;
}
