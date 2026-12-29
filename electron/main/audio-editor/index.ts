import { createHash, randomUUID } from 'node:crypto';
import { editorTiming } from '../media-editing/timing';
import { DraftStore, captionFields, digest } from '../media-editing/drafts';
import { recentEdits } from '../media-editing/recent';
import { captionRequest, textRequest, exportText, readCaptions } from '../media-editing/captions';
import { stamp, fingerprint } from '../media-editing/files';
import { exportPageSchema } from '../media-editing/export-batch';
import { StudioReturn, acceptTranscript, prepareTranscript, type StudioReader } from '../media-editing/studio-return';
import { ExportHistory, fileAction } from '../media-editing/history';
import { checkExportSource, exportEndState } from '../media-editing/export-errors';
import { lstat, open, readFile } from 'node:fs/promises';
import path from 'node:path';
import { dialog, ipcMain, shell, type BrowserWindow } from 'electron';
import { z } from 'zod';
import { SCOPES, type Draft, type Job, type Project } from '../../../src/audio-editor/contract';
import { exportMix, scopeIssue } from '../../../src/media-editing/export-plan';
import { assetPath, assetDirectory } from '../audio-recorder/dual';
import { BITRATES_KBPS, markLabelsSchema, marksSchema, MAX_MARKS, mixSchema, RECORDING_FORMATS, roles, type Mix } from '../../../src/audio-recorder/contract';
import { parseWavHeader } from '../audio-recorder/wav';
import { BLOCK, clips, silent, validSample, duration, editSchema, initialEdit, length, PREVIEW, RATE, spanSchema, validEdit } from '../../../src/audio-editor/timeline';
import { mediaConverterSupported } from '../../../src/media-converter/contract';
import { MediaProber } from '../media-converter/engine/probe';
import { MediaRuntime } from '../media-converter/engine/runtime';
import { mainWindowTrust } from '../media-converter/ipc';
import type { LocalSubtitleResourceEnvironment } from '../subtitle-studio/transcription/native/resource-path';
import { Loudness } from './leveling';
import { exportAudio, peaks, render, type DecodeCache, type Input } from './render';

import { AudioVersions, versionName } from './versions';
const filePath = z.string().min(1).max(32767).refine(value => path.isAbsolute(value) && !value.includes('\0'));
const trackIndex = z.number().int().min(0).max(65535);
const source = z.object({ id: z.string().uuid(), track: trackIndex }).strict();
const draft = source.extend({ edit: editSchema });
const saved = z.object({ ...captionFields, markLabels: markLabelsSchema.optional(), mix: mixSchema.optional(), marks: z.array(z.number().int().nonnegative()).max(MAX_MARKS).optional(), version: z.literal(1), path: filePath, fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  track: trackIndex, edit: editSchema, rate: z.literal(RATE) });
type Linked = { files: Record<'system' | 'input', string>; stamps: string[]; stemFrames: Record<'system' | 'input', number>; frames: number; mix: Mix; key: string };
type Session = { tracks: Map<number, { ordinal: number; offset: number }>; loudness: Loudness; cache: DecodeCache; linked?: Linked; project: Project; path: string; fingerprint: string; demuxer: string; stamp: string; stop: AbortController };

async function linkedTracks(file: string, mix: Mix, base: string): Promise<Linked> {
  if (!(await lstat(assetDirectory(file))).isDirectory()) throw new Error('Missing track folder');
  const files = { system: assetPath(file, 'system'), input: assetPath(file, 'input') };
  const stamps = [];
  const hash = createHash('sha256').update(base);
  const stemFrames = { system: 0, input: 0 };
  for (const role of roles) {
    const name = files[role];
    stamps.push(await stamp(name));
    hash.update(await fingerprint(name));
    const handle = await open(name, 'r');
    try {
      const header = Buffer.alloc(44);
      await handle.read(header, 0, header.length, 0);
      const parsed = parseWavHeader(header);
      if (!parsed || parsed.channels !== 2 || parsed.sampleRate !== RATE || parsed.dataBytesInHeader + 44 !== (await handle.stat()).size ||
        !parsed.dataBytesInHeader || parsed.dataBytesInHeader % 4) throw new Error('Incomplete tracks');
      stemFrames[role] = parsed.dataBytesInHeader / 4;
    } finally { await handle.close(); }
  }
  if (stemFrames.system !== stemFrames.input) {
    const manifest = path.join(assetDirectory(file), 'tracks.json');
    const info = await lstat(manifest);
    if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('Missing track metadata');
    const data = JSON.parse(await readFile(manifest, 'utf8'));
    if (data.version !== 1 || roles.some(role => data.frames?.[role] !== stemFrames[role])) throw new Error('Track changed');
  }
  return { files, stamps, stemFrames, frames: Math.max(stemFrames.system, stemFrames.input), mix, key: hash.digest('hex') };
}

export function registerAudioEditor(options: {
  studioForEditor?: StudioReader;
  getWindow: () => BrowserWindow | null;
  environment: LocalSubtitleResourceEnvironment;
  userDataPath: string;
  recordingMix: (id: string) => Mix | undefined;
  recording: (id: string) => string | null;
  capturing: () => boolean;
  convert: (file: string) => Promise<{ itemId: string } | null>;
}) {
  const trusted = mainWindowTrust(options.getWindow);
  const root = path.join(options.userDataPath, 'audio-editor');
  const runtime = new MediaRuntime({ environment: options.environment, workingDirectory: path.join(root, 'work') });
  const prober = new MediaProber({ runtime });
  const drafts = new DraftStore(root);
  const studio = new StudioReturn('audio', options.studioForEditor);
  const history = new ExportHistory({ capturing: options.capturing, convert: options.convert,
    reveal: file => shell.showItemInFolder(file), open: file => shell.openPath(file) });
  const versions = new AudioVersions(root);
  let current: Session | undefined;
  let restoring: Promise<Project | 'missing' | null> | undefined;
  let output: { path: string; stamp: string }[] = [];
  let job: Job | null = null;
  let exporting: { stop: AbortController; done: Promise<void> } | undefined;
  let opening = false;
  let preview: AbortController | undefined;
  let closed = false;
  const channels: string[] = [];
  function handle<T>(name: string, schema: z.ZodType<T>, action: (data: T) => unknown) {
    const channel = 'audio-editor:' + name;
    channels.push(channel);
    ipcMain.handle(channel, async (event, data) => {
      if (closed || !trusted(event) || !mediaConverterSupported(process.platform, process.arch)) throw new Error('Unavailable');
      try { return await action(schema.parse(data)); }
      catch { throw new Error('Audio editor operation failed: ' + name); }
    });
  }
  async function choose(folder: boolean) {
    const win = options.getWindow();
    if (!win) throw new Error('Missing window');
    const result = await dialog.showOpenDialog(win, { properties: [folder ? 'openDirectory' : 'openFile'] });
    return result.canceled ? null : result.filePaths[0] || null;
  }
  async function readDraft(file = drafts.last): Promise<z.infer<typeof saved> | null> {
    await drafts.pending;
    const content = await readFile(file, 'utf8').catch(() => null);
    if (!content) return null;
    const data = JSON.parse(content);
    if (file === drafts.last && data.version === undefined) {
      const fingerprint = digest.parse(data.fingerprint);
      const draft = await readDraft(drafts.draft(fingerprint));
      if (draft?.fingerprint !== fingerprint) throw new Error('Invalid draft pointer');
      return draft;
    }
    return saved.parse(data);
  }
  function persist(session: Session, request: Draft) {
    const { fingerprint, project } = session;
    return drafts.write(fingerprint, { version: 1, rate: RATE, path: session.path, fingerprint, mix: session.linked?.mix, marks: project.marks, markLabels: project.markLabels,
      track: request.track, edit: request.edit }, { fingerprint }, project.captions);
  }
  /** `restore`: only as the source of the last edit, or of the one with this key. */
  async function load(file: string, restore: boolean | string = false, mix?: Mix, marks?: number[], labels?: string[]) {
    if (opening || exporting) throw new Error('Busy');
    opening = true;
    try {
      const before = await stamp(file);
      const base = await fingerprint(file);
      const recent = restore ? await readDraft(restore === true ? undefined : drafts.draft(restore)) : null;
      const config = mix ?? recent?.mix;
      const linked = config?.keepTracks ? await linkedTracks(file, config, base).catch(() => undefined) : undefined;
      const key = linked?.key ?? base;
      const previous = recent ?? await readDraft(drafts.draft(key)).catch(() => null);
      if (restore && key !== previous?.fingerprint) throw new Error('Source changed');
      const result = await prober.probe(file);
      if (!result.ok || before !== await stamp(file) || closed) throw new Error('Cannot open');
      const info = result.info;
      const tracks = info.audio.map(a => ({
        index: a.index, codec: a.codec, label: [a.title, a.language, a.codec.toUpperCase()].filter(Boolean).join(' · '),
        channels: a.channels === 1 ? 1 : 2, sampleRate: a.sampleRate ?? RATE,
        ...editorTiming(info, a),
      })).filter(a => a.frames > 0);
      if (!tracks.length) throw new Error('No audio');
      if (linked) {
        tracks[0].frames = linked.frames;
        tracks[0].sampleRate = RATE;
        tracks[0].channels = 2;
        tracks[0].label = 'WAV · PCM';
        tracks[0].codec = 'pcm_s16le';
      }
      const video = !!info.video.length;
      const resume = previous?.fingerprint === key ? previous : null;
      const track = resume ? tracks.find(t => t.index === resume.track) : tracks.length === 1 ? tracks[0] : null;
      if (resume && (!track || !!resume.edit.stems !== !!linked || !validEdit(resume.edit, track.frames))) throw new Error('Invalid draft');
      const known = (marks ? marks.map(ms => Math.round(ms * RATE / 1000)) : resume?.marks)?.filter(at => tracks.some(t => at < t.frames));
      const project: Project = { ...known?.length && { marks: known, markLabels: marks ? labels : resume?.markLabels }, stemFrames: linked?.stemFrames, unlinked: !!config?.keepTracks && !linked,
        captions: resume ? await drafts.captions(key, resume) : undefined, id: randomUUID(), name: path.basename(file), mix: linked?.mix, tracks, video, track: track?.index ?? null,
        edit: resume?.edit ?? (track ? initialEdit(track.frames, linked?.mix) : null) };
      preview?.abort();
      current?.stop.abort();
      const trackTimes = new Map(info.audio.map(a => [a.index, { ordinal: a.typeIndex + 1,
        offset: editorTiming(info, a).clock?.origin ?? Math.round(((a.startTimeUs ?? info.startTimeUs ?? 0) - (info.startTimeUs ?? 0)) * RATE / 1e6) }]));
      current = { tracks: trackTimes, cache: {}, loudness: new Loudness(), linked, path: file, stamp: before, project, fingerprint: key, demuxer: info.container.demuxer, stop: new AbortController() };
      output = [];
      job = null;
      return project;
    } finally { opening = false; }
  }
  function resolve(request: { id: string; track: number; edit?: Draft['edit'] }) {
    const session = current;
    const track = session?.project.tracks.find(t => t.index === request.track);
    if (!session || session.project.id !== request.id || !track || (request.edit && (!!request.edit.stems !== !!session.linked || !validEdit(request.edit, track.frames)))) throw new Error('Invalid reference');
    const verify = async () => {
      if (session.linked) {
        if (!(await lstat(assetDirectory(session.path))).isDirectory()) throw new Error('Source changed');
        for (const [i, role] of roles.entries()) {
          if (session.linked.stamps[i] !== await stamp(session.linked.files[role])) throw new Error('Track changed');
        }
      }
      if (session !== current || session.stamp !== await stamp(session.path)) throw new Error('Source changed');
    };
    return { session, verify, input: { runtime, track, cache: session.cache, stemFrames: session.linked?.stemFrames, stems: session.linked?.files, path: session.path, demuxer: session.demuxer, signal: session.stop.signal } };
  }
  async function resume(): Promise<Project | 'missing' | null> {
    try {
      if (current) {
        if (await stamp(current.path) === current.stamp) return current.project;
        return 'missing';
      }
      const previous = await readDraft();
      return previous ? await load(previous.path, true) : null;
    } catch { return 'missing'; }
  }
  handle('resume', z.undefined(), () => restoring ??= resume().finally(() => { restoring = undefined; }));
  handle('pick', z.boolean(), async relink => {
    const file = await choose(false);
    return file ? load(file, relink) : null;
  });
  handle('drop', filePath, file => load(file));
  handle('recording', z.object({ id: z.string().min(1).max(128), marks: marksSchema.optional(), markLabels: markLabelsSchema.optional() }).strict(), ({ id, marks, markLabels }) =>
    load(filePath.parse(options.recording(id)), false, options.recordingMix(id), marks, markLabels));
  handle('recent', z.undefined(), () => recentEdits(drafts, current?.fingerprint));
  handle('reopen', z.object({ key: digest, relink: z.boolean() }).strict(), async ({ key, relink }) => {
    const file = relink ? await choose(false) : (await readDraft(drafts.draft(key)))?.path;
    return file ? load(file, key) : null;
  });
  handle('forget', digest, async key => {
    await versions.pending;
    if (key === current?.fingerprint) throw new Error('In use');
    return drafts.forget(key);
  });
  handle('versions', source, request => versions.list(resolve(request).session.fingerprint, request.track));
  handle('create-version', draft.extend({ name: versionName }), async request => {
    const { session, verify } = resolve(request);
    await verify();
    return versions.create(session.fingerprint, request.track, request.name, request.edit, session.project.captions);
  });
  const versionRef = source.extend({ version: z.string().uuid() });
  handle('restore-version', versionRef, async request => {
    if (exporting || opening) throw new Error('Busy');
    const { session, verify } = resolve(request);
    const version = await versions.read(session.fingerprint, request.track, request.version);
    await verify();
    resolve({ ...request, edit: version.edit });
    const before = session.project;
    session.project = { ...before, track: request.track, ...version };
    try { await persist(session, { ...request, edit: version.edit }); }
    catch (error) { session.project = before; throw error; }
    return version;
  });
  handle('remove-version', versionRef, request =>
    versions.remove(resolve(request).session.fingerprint, request.track, request.version));
  handle('save', draft, request => {
    const { session } = resolve(request);
    session.project = { ...session.project, track: request.track, edit: request.edit };
    return persist(session, request);
  });
  handle('captions', captionRequest, async request => {
    const session = current;
    if (!session || request.id !== session.project.id || request.stream !== undefined) throw new Error('Invalid source');
    const { id, edit, track } = session.project;
    if (!edit || track === null) throw new Error('No track');
    const file = request.clear ? null : await choose(false);
    if (!file && !request.clear) return null;
    const text = file ? await readCaptions(file, session.project.tracks.find(t => t.index === track)!.frames) : undefined;
    if (session !== current) throw new Error('Source changed');
    session.project.captions = text;
    await persist(session, { id, track, edit: session.project.edit ?? edit });
    return text ?? null;
  });
  handle('save-text', textRequest, async request => {
    const project = current?.project;
    if (!project?.captions || project.track === null) throw new Error('Missing subtitles');
    const { session, verify } = resolve({ id: request.id, track: project.track, edit: { ...initialEdit(1), parts: request.parts } });
    await verify();
    return exportText(project.directory ?? path.dirname(session.path), project.name, project.captions, request.parts, request.tempo);
  });
  handle('peaks', source.extend({ denoise: editSchema.shape.denoise.optional(), role: z.enum(roles).optional(), block: z.number().int().nonnegative().max(288000) }), async request => {
    const { session, input, verify } = resolve(request);
    if (request.denoise && !validSample(request.denoise.sample, input.track.frames)) throw new Error('Invalid sample');
    if (request.block * BLOCK >= input.track.frames) throw new Error('Invalid block');
    await verify();
    return request.denoise ? peaks(input, request.block, request.role, request.denoise) : session.loudness.measure(input, request.block, request.role);
  });
  handle('preview', draft.extend({ ...spanSchema.shape, selectionEdges: z.literal(true).optional() }), async request => {
    if (options.capturing()) return 'recording';
    const { session, input, verify } = resolve(request);
    if (length(request) > PREVIEW) throw new Error('Invalid preview');
    preview?.abort();
    const stop = preview = new AbortController();
    await verify();
    stop.signal.throwIfAborted();
    const pcm = await render(await session.loudness.prepare({ ...input, signal: stop.signal }, request.edit), request.edit, request, request.selectionEdges);
    return options.capturing() ? 'recording' : new Uint8Array(pcm);
  });
  handle('stop-preview', z.undefined(), () => preview?.abort());
  handle('prepare-transcription', prepareTranscript, request => {
    const { session, input, verify } = resolve(request);
    const timing = session.tracks.get(request.track);
    if (!timing) throw new Error('Missing track');
    return studio.prepare({
      file: session.path, ordinal: timing.ordinal, offset: timing.offset, frames: input.track.frames,
      current: () => session.project.captions,
      verify: async () => {
        await verify();
        if (session.project.track !== request.track || !session.project.edit || opening || exporting || closed)
          throw new Error('Project changed');
      },
      write: async captions => {
        const before = session.project.captions;
        session.project.captions = captions;
        try { await persist(session, { ...request, edit: session.project.edit! }); }
        catch (error) { if (session.project.captions === captions) session.project.captions = before; throw error; }
      },
    });
  });
  handle('accept-transcript', acceptTranscript, request => studio.accept(request));
  handle('source-path', z.string().uuid(), async id => {
    const session = current;
    if (!session || session.project.id !== id || session.stamp !== await stamp(session.path)) throw new Error('Source changed');
    return session.path;
  });
  handle('directory', z.undefined(), async () => {
    const folder = await choose(true);
    if (folder && current) current.project.directory = folder;
    return folder;
  });
  handle('export', draft.extend({ outputName: z.string().max(256).optional(), scope: z.enum(SCOPES), format: z.enum(RECORDING_FORMATS), bitrate: z.literal(BITRATES_KBPS) }), request => {
    if (exporting || opening) throw new Error('Busy');
    const { session, input, verify } = resolve(request);
    const { edit, scope, format, bitrate } = request;
    const pieces = scope === 'clips' ? clips(edit) : [scope === 'selection' ? edit.selection : { start: 0, end: duration(edit.parts) }];
    if (scopeIssue(scope, edit.selection, pieces.length) || pieces.some(piece => length(piece) <= 0) || silent(edit)
      || exportMix(edit, scope === 'selection', input.stemFrames)?.route === 'none') throw new Error('Invalid export');
    const stop = new AbortController();
    const folder = current?.project.directory ?? path.dirname(input.path);
    output = [];
    const entry = history.begin(session.project.name);
    const state: Job = { id: entry.id, progress: 0 };
    job = state;
    const done = checkExportSource(verify).then(() => session.loudness.prepare({ ...input, signal: stop.signal }, edit)).then(ready => exportAudio(ready, edit, pieces, { format, bitrate, outputName: request.outputName, selectionEdges: scope === 'selection' }, folder, prober, verify,
      progress => { state.progress = progress; }, entry.report)).then(async files => {
      output = await entry.check(files);
      state.files = files.map(file => path.basename(file));
      state.transcription = { id: entry.id, count: files.length };
      state.progress = 100;
    }).catch(error => {
      Object.assign(state, { progress: 0, ...exportEndState(error, stop.signal) });
    }).finally(() => { entry.finish(state); exporting = undefined; });
    exporting = { stop, done };
    return entry.id;
  });
  handle('status', z.undefined(), () => job);
  handle('exports', z.uuid().optional(), id => history.list(id));
  handle('export-file', fileAction, request => history.act(request));
  handle('cancel', z.undefined(), () => { exporting?.stop.abort(); return exporting?.done; });
  handle('transcription-files', exportPageSchema, request => history.transcription(request));
  handle('output', z.enum(['play', 'reveal', 'convert']), async action => {
    const files = output.map(item => item.path);
    if (!files.length) throw new Error('Output unavailable');
    for (const { path: file, stamp: known } of output) if (known !== await stamp(file)) throw new Error('Output unavailable');
    if (action === 'convert') {
      let first: string | undefined;
      for (const file of files) {
        const item = await options.convert(file);
        if (!item) throw new Error('Converter busy');
        first ??= item.itemId;
      }
      return { itemId: first };
    }
    if (action === 'reveal') shell.showItemInFolder(files[0]);
    else if (options.capturing() || await shell.openPath(files[0])) throw new Error('Playback unavailable');
    return {};
  });
  return { async shutdown() {
    closed = true;
    for (const channel of channels) ipcMain.removeHandler(channel);
    current?.stop.abort();
    preview?.abort();
    exporting?.stop.abort();
    prober.dispose();
    await Promise.all([drafts.pending, versions.pending, exporting?.done]);
  } };
}
