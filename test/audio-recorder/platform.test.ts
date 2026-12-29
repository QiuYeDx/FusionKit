import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recorderUnsupportedReason, recordingFormatsFor } from '../../src/audio-recorder/contract';
import { RecordingFinalizer } from '../../electron/main/audio-recorder/finalize';
import { defaultRecordingDirectory, OutputDirectorySetting } from '../../electron/main/audio-recorder/settings';
import { afconvertArgs, encodeWithAfconvert } from '../../electron/main/audio-recorder/mac-encoder';
import { wavHeader } from '../../electron/main/audio-recorder/wav';
import { createAudioRecorderApi } from '../../electron/preload/audio-recorder-api';
import { formatAccelerator } from '../../src/pages/Tools/Media/AudioRecorder/accelerator';

const run = promisify(execFile);

describe('where the recorder runs', () => {
  it('honours a redirected music folder and uses the profile Music path only when the OS has none', () => {
    const base = path.resolve('fresh-profile'), music = path.resolve('redirected');
    expect(defaultRecordingDirectory(() => music, () => { throw new Error('Unexpected fallback'); }))
      .toBe(path.join(music, 'FusionKit 录音'));
    for (const invalid of ['', 'relative', music + '\0']) {
      expect(defaultRecordingDirectory(() => invalid, () => base)).toBe(path.join(base, 'Music', 'FusionKit 录音'));
    }
  });

  it('can still use a custom folder, restart and reset without creating the missing music directory', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'fk-music-'));
    try {
      const file = path.join(root, 'settings.json');
      const custom = path.join(root, 'custom');
      const load = async () => {
        const defaultDirectory = defaultRecordingDirectory(() => { throw new Error("Failed to get 'music' path"); }, () => root);
        const settings = new OutputDirectorySetting({ file, defaultDirectory });
        await settings.load();
        return settings;
      };
      const initial = await load();
      const fallback = { path: path.join(root, 'Music', 'FusionKit 录音'), isDefault: true };
      expect(initial.get()).toEqual(fallback);
      await initial.set(custom);
      const restored = await load();
      expect(restored.get()).toEqual({ path: custom, isDefault: false });
      await restored.reset();
      expect((await load()).get()).toEqual(fallback);
      expect(await readdir(root)).toEqual(['settings.json']);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('needs Windows or macOS 14.2', () => {
    expect(recorderUnsupportedReason('win32', '10.0.26100')).toBeNull();
    for (const version of ['14.2', '14.2.1', '15.0', '27.2.1']) expect(recorderUnsupportedReason('darwin', version)).toBeNull();
    for (const version of ['12.7.6', '13.6', '14.0', '14.1.2', '']) expect(recorderUnsupportedReason('darwin', version)).toBe('macos_version');
    expect(recorderUnsupportedReason('linux', '6.1')).toBe('platform');
  });

  it('tells the page the platform and only the formats it can save', () => {
    const ipc = { invoke: async () => undefined, on: () => undefined, removeListener: () => undefined };
    expect(createAudioRecorderApi(ipc, 'darwin', '15.1')).toMatchObject({ supported: true, platform: 'darwin', formats: ['m4a', 'flac', 'wav'] });
    expect(createAudioRecorderApi(ipc, 'darwin', '13.0').supported).toBe(false);
    expect(createAudioRecorderApi(ipc, 'win32', '10').formats).toEqual(recordingFormatsFor('win32'));
  });

  it('writes shortcuts the way each system does', () => {
    expect(formatAccelerator('Ctrl+Alt+Shift+F9', false)).toBe('Ctrl + Alt + Shift + F9');
    expect(formatAccelerator('Ctrl+Alt+R', true)).toBe('⌃⌥R');
  });
});

describe('the macOS encoder', () => {
  it('keeps one channel within what the system encoder accepts', () => {
    const job = { format: 'm4a', bitrateKbps: 320, spoolPath: '/in.wav' } as const;
    expect(afconvertArgs({ ...job, channels: 2 }, '/out')).toContain('320000');
    expect(afconvertArgs({ ...job, channels: 1 }, '/out')).toContain('256000');
    expect(() => afconvertArgs({ ...job, format: 'mp3' }, '/out')).toThrow();
  });
});

describe.runIf(process.platform === 'darwin')('the macOS encoder, for real', () => {
  let root: string;
  beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'fk-rec-mac-')); });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it.each([['m4a', 1, 320], ['m4a', 2, 192], ['flac', 1, 192], ['flac', 2, 192]] as const)('saves %s with %i channel(s) and leaves no partial', async (format, channels, bitrateKbps) => {
    const frames = 48_000 * 2;
    const data = Buffer.alloc(frames * channels * 2);
    for (let i = 0; i < frames * channels; i++) data.writeInt16LE(Math.round(8_000 * Math.sin((2 * Math.PI * 440 * Math.floor(i / channels)) / 48_000)), i * 2);
    const spoolPath = path.join(root, 'audio.wav');
    await writeFile(spoolPath, Buffer.concat([wavHeader({ sampleRate: 48_000, channels }, data.length), data]));
    const output = path.join(root, '录音 out');
    const finalizer = new RecordingFinalizer({ run: async () => { throw new Error('ffmpeg is not used on macOS'); } }, encodeWithAfconvert);
    const result = await finalizer.run({ id: 'a', spoolPath, format, bitrateKbps, channels, durationMs: 2_000, outputDirectory: output, baseName: '系统录音 1' });
    expect(await readdir(output)).toEqual([`系统录音 1.${format}`]);
    expect(result.sizeBytes).toBeGreaterThan(5_000);
    const { stdout } = await run('/usr/bin/afinfo', [result.filePath]);
    expect(stdout).toContain(`${channels} ch,  48000 Hz`);
    expect(Number(/estimated duration: ([\d.]+)/.exec(stdout)![1])).toBeCloseTo(2, 1);
    if (format === 'flac') {
      const back = path.join(root, 'back.wav');
      await run('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16', result.filePath, back]);
      expect((await readFile(back)).subarray(-data.length).equals(data)).toBe(true);
    }
  });
});
