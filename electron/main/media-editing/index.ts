import { randomUUID } from 'node:crypto';
import { DraftStore, captionFields, digest } from './drafts';
import { recentEdits } from './recent';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { dialog, ipcMain, shell, type BrowserWindow } from 'electron';
import { z } from 'zod';
import { BLOCK, MAX_PARTS, RATE, clips, editSchema, initialEdit, spanSchema, treated, validEdit, validSample, type Edit } from '../../../src/audio-editor/timeline';
import { audioCoverage } from './timing';
import { favoriteClips, copyIssue, lowerBound, MAX_FILES, planCuts } from '../../../src/media-editing/timeline';
import { cutBudget, scopeIssue } from '../../../src/media-editing/export-plan';
import { segment } from '../../../src/media-editing/segments';
import { isSteady, savedLength } from '../../../src/media-editing/pace';
import { IndexProblem } from './packet-index';
import type { VideoOpening, VideoDraft, VideoJob, VideoProject } from '../../../src/media-editing/contract';
import type { LocalSubtitleResourceEnvironment } from '../subtitle-studio/transcription/native/resource-path';
import { mediaConverterSupported, targetBytesSchema } from '../../../src/media-converter/contract';
import { MediaProber } from '../media-converter/engine/probe';
import { MediaRuntime } from '../media-converter/engine/runtime';
import { mainWindowTrust } from '../media-converter/ipc';
import { readTrack } from '../audio-editor/render';
import { Loudness } from '../audio-editor/leveling';
import { wavHeader } from '../audio-recorder/wav';
import { fingerprint, stamp } from './files';
import { exportPageSchema } from './export-batch';
import { StudioReturn, acceptTranscript, prepareTranscript, type StudioReader } from './studio-return';
import { ExportHistory, fileAction } from './history';
import { checkExportSource, exportEndState } from './export-errors';
import { serveMedia, type Media } from './stream';
import { mediaUrl } from '../../../src/media-editing/media-url';
import { captionRequest, exportText, readCaptions, textRequest } from './captions';
import { GIF_SECONDS, gifSchema, isPlain, lookSchema, PLAIN, SIZES, validLook } from '../../../src/media-editing/look';
import { embeddedText, exportVideos, indexVideo, picture, previewVideo, shownAs, snapshot, soundInput, validBoundaries, type VideoInput } from './video';

const filePath = z.string().max(32767).refine(s => path.isAbsolute(s) && !s.includes('\0'));
const state = z.object({ edit: editSchema, audio: z.number().int().nonnegative().nullable(), look: lookSchema.default(PLAIN) }).strict();
const saved = state.extend({ version: z.literal(1), key: z.string().length(64), path: filePath, ...captionFields });
const draft = state.extend({ id: z.string().uuid() });
type Session = VideoInput & { key: string; stamp: string; stop: AbortController;
  /** Available before the representative thumbnail from later in the video is cached. */
  firstFrame?: string;
  /** The pieces made for a player that cannot read the source, by name. */
  pieces: Map<string, Promise<string>>;
  loudness: Loudness;
  /** The sound a player listens to, by block, the ones used last at the end. */
  heard: Map<string, Promise<Buffer>> };
/** Blocks of 30 s kept at hand: those around the playhead and after the next cuts. */
const HEARD = 8;
const total = (project: VideoProject) => project.frames[project.frames.length - 1];
function valid(project: VideoProject, { edit, audio, look }: Pick<VideoDraft, 'edit' | 'audio'> & { look?: VideoDraft['look'] }) {
  return (!look || validLook(look, project, total(project))) && (audio === null || project.audioTracks.some(a => a.index === audio)) && !edit.stems && !edit.muted &&
    edit.gain === 100 && !edit.levels.length && isSteady(edit) && validEdit(edit, total(project)) && validBoundaries(project, edit.parts) && validBoundaries(project, edit.favorites ?? []);
}

export function registerVideoTrimmer(options: {
  studioForEditor?: StudioReader;
  convert?: (file: string) => Promise<{ itemId: string; duplicate: boolean } | null>;
  getWindow: () => BrowserWindow | null; environment: LocalSubtitleResourceEnvironment; userDataPath: string; capturing: () => boolean;
}) {
  const root = path.join(options.userDataPath, 'video-trimmer');
  const runtime = new MediaRuntime({ environment: options.environment, workingDirectory: path.join(root, 'work') });
  const prober = new MediaProber({ runtime });
  const trust = mainWindowTrust(options.getWindow);
  const channels: string[] = [];
  let current: Session | undefined;
  let opening: AbortController | undefined;
  let progress: VideoOpening | null = null;
  // Reopening short or medium projects in this process is common. Keep at most two indices and 64 MiB.
  const indices = new Map<string, Awaited<ReturnType<typeof indexVideo>>>();
  const weight = (ix: Awaited<ReturnType<typeof indexVideo>>) => ix.frames.byteLength + ix.keys.length * 96;
  let job: VideoJob | null = null;
  let exporting: { stop: AbortController; done: Promise<void> } | undefined;
  let outputs: { path: string; stamp: string }[] = [];
  const drafts = new DraftStore(root);
  const studio = new StudioReturn('video', options.studioForEditor);
  const history = new ExportHistory({ capturing: options.capturing, convert: options.convert,
    reveal: file => shell.showItemInFolder(file), open: file => shell.openPath(file) });
  const pieces = path.join(root, 'pieces');
  const discard = (id = '') => rm(path.join(pieces, id), { recursive: true, force: true }).catch(() => undefined);
  // What a crash left behind.
  let making: Promise<unknown> = discard();
  let closed = false;
  let restoring: Promise<VideoProject | 'missing' | null> | undefined;
  function handle<T>(name: string, schema: z.ZodType<T>, action: (value: T) => unknown) {
    const channel = 'video-trimmer:' + name;
    channels.push(channel);
    ipcMain.handle(channel, async (event, data) => {
      if (closed || !mediaConverterSupported(process.platform, process.arch) || !trust(event)) throw new Error('Unavailable');
      try { return await action(schema.parse(data)); }
      catch { throw new Error('Video editor operation failed: ' + name); }
    });
  }
  async function choose(folder = false) {
    const win = options.getWindow();
    if (!win) throw new Error('Missing window');
    const result = await dialog.showOpenDialog(win, { properties: [folder ? 'openDirectory' : 'openFile'] });
    return result.canceled ? null : result.filePaths[0] || null;
  }
  function resolve(id: string) {
    if (!current || current.project.id !== id) throw new Error('Stale source');
    return current;
  }
  async function unchanged(session: Session) {
    if (await stamp(session.path) !== session.stamp || current !== session || closed) throw new Error('Source changed');
  }
  function checked(request: VideoDraft) {
    const session = resolve(request.id);
    if (!valid(session.project, request)) throw new Error('Invalid edit');
    return session;
  }
  /** The source, if the request names one of its frames and a look that fits it. */
  async function shown({ id, at, look }: { id: string; at: number; look?: VideoDraft['look'] }) {
    const session = resolve(id);
    const { project } = session;
    await unchanged(session);
    if (at >= total(project) || project.frames[lowerBound(project.frames, at)] !== at || (look && !validLook(look, project))) throw new Error('Invalid frame');
    return session;
  }
  /** One at a time: the player asks for the piece it needs before the one after it. */
  function piece(session: Session, audio: number | null, index: number) {
    const name = (audio ?? 'none') + '-' + index + '.mp4';
    const known = session.pieces.get(name);
    if (known) return known;
    const parts = segment(session.project.frames, index);
    if (!session.project.exact || !parts) throw new Error('No such piece');
    const folder = path.join(pieces, session.project.id);
    const file = path.join(folder, name);
    const made = making.catch(() => undefined).then(async () => {
      session.signal.throwIfAborted();
      await mkdir(folder, { recursive: true });
      await previewVideo(session, { parts: [parts], mode: 'exact', audio, quality: 'standard' }, file);
      return file;
    });
    making = made;
    session.pieces.set(name, made);
    made.catch(() => session.pieces.delete(name));
    return made;
  }
  /** A track of the source as one long WAV file, of which only what is asked for is ever made. */
  function listen(session: Session, track: number, denoise: Edit['denoise']): Media {
    const { heard } = session;
    const input = soundInput(session, track, 2);
    const { channels, frames } = input.track;
    const stride = channels * 2, bytes = frames * stride;
    const header = wavHeader({ sampleRate: RATE, channels }, bytes);
    const read = (block: number) => {
      const key = JSON.stringify([track, block, denoise]);
      const reading = heard.get(key) ?? readTrack(input, block, denoise);
      heard.delete(key);
      heard.set(key, reading);
      reading.catch(() => heard.delete(key));
      if (heard.size > HEARD) heard.delete(heard.keys().next().value!);
      return reading;
    };
    return { size: header.length + bytes, async *read(start, end) {
      if (start < header.length) yield header.subarray(start, end + 1);
      for (let at = Math.max(0, start - header.length); at <= end - header.length;) {
        const block = Math.floor(at / (BLOCK * stride)), offset = at - block * BLOCK * stride;
        // In small portions: a player that jumps away has no use for the rest.
        const part = (await read(block)).subarray(offset, Math.min(offset + 128 * 1024, end - header.length + 1 - block * BLOCK * stride));
        if (!part.length) return;
        yield part;
        at += part.length;
      }
    } };
  }
  const unserve = mediaConverterSupported(process.platform, process.arch) ? serveMedia('trim', async (id, [kind, track, index, ...sample]) => {
    const session = resolve(id);
    await unchanged(session);
    if (kind === 'source') return session.path;
    const audio = track === 'none' ? null : Number(track);
    if (kind === 'sound' && session.project.audioTracks.some(a => a.index === audio)) {
      const denoise = index === 'plain' ? null : editSchema.shape.denoise.parse({ strength: index, sample: { start: Number(sample[0]), end: Number(sample[1]) } });
      if (denoise && !validSample(denoise.sample, total(session.project))) throw new Error('Invalid sample');
      return listen(session, audio!, denoise);
    }
    if (kind !== 'piece' || !/^\d+$/.test(index) || (audio !== null && !session.project.audioTracks.some(a => a.index === audio))) throw new Error('Unknown media');
    return piece(session, audio, Number(index));
  }) : () => undefined;
  const last = drafts.last;
  function persist(session: Session) {
    const { edit, audio, look, captions } = session.project;
    const pointer = { path: session.path, key: session.key };
    return drafts.write(session.key, { ...pointer, version: 1, edit, audio, look }, pointer, captions);
  }
  /** `restore`: only as the source of the last edit, or of the one with this key. */
  async function load(file: string, restore: boolean | string = false) {
    if (opening || exporting || closed) throw new Error('Busy');
    const stop = opening = new AbortController();
    const status: VideoOpening = { id: randomUUID(), stage: 'probe', frames: 0 };
    progress = status;
    const loader = new MediaProber({ runtime });
    stop.signal.addEventListener('abort', () => loader.dispose(), { once: true });
    try {
      const before = await stamp(file);
      const key = await fingerprint(file);
      await drafts.pending;
      if (restore && (restore === true ? JSON.parse(await readFile(last, 'utf8')).key : restore) !== key) throw new Error('Wrong source');
      stop.signal.throwIfAborted();
      const result = await loader.probe(file);
      stop.signal.throwIfAborted();
      if (!result.ok || result.info.kind !== 'video') throw new IndexProblem('codec');
      const info = result.info;
      status.stage = 'index';
      const cacheId = [key, before, info.primaryVideoIndex].join(':');
      const index = indices.get(cacheId) ?? await indexVideo(runtime, file, info, stop.signal, count => { status.frames = count; });
      const { frames, keys, video, total: end, delays, offset, unsafeKeys, first } = index;
      stop.signal.throwIfAborted();
      status.stage = 'preview';
      status.frames = frames.length - 1;
      const audioTracks = info.audio.map(a => ({ coverage: audioCoverage(a, first), copy: ['aac', 'mp3', 'alac', 'ac3', 'eac3'].includes(a.codec), index: a.index, label: [String(a.typeIndex + 1), a.title, a.language, a.codec.toUpperCase(), a.channels && a.channels + ' ch'].filter(Boolean).join(' · ') }));
      const subtitles = info.subtitles.filter(s => s.kind === 'text').map(s => ({ index: s.index, label: [String(s.typeIndex + 1), s.title, s.language, s.codec.toUpperCase()].filter(Boolean).join(' · ') }));
      const id = randomUUID();
      const project: VideoProject = {
        id, media: mediaUrl('trim', id), offset, name: path.basename(file), look: PLAIN, ...shownAs(video), codec: video.codec,
        hdr: video.hdr.format, vfr: video.isVfr, fps: video.fps ?? 25, frames, keys, unsafeKeys, audioTracks, subtitles,
        embedded: info.subtitles.length, chapters: info.chapters, edit: initialEdit(end),
        audio: info.audio.find(a => a.default)?.index ?? audioTracks[0]?.index ?? null,
        copy: keys[0] === 0 && ['h264', 'hevc', 'mpeg4', 'av1'].includes(video.codec),
        exact: video.hdr.format === 'none' && video.width <= 4096 && video.height <= 4096 && (video.bitDepth ?? 8) <= 8,
      };
      const raw = await readFile(drafts.draft(key), 'utf8').catch(() => null);
      const previous = raw && saved.safeParse(JSON.parse(raw));
      if (previous && previous.success && previous.data.key === key && valid(project, previous.data)) {
        const { edit, audio, look } = previous.data;
        const captions = await drafts.captions(key, previous.data);
        Object.assign(project, { edit, audio, look, captions });
      }
      const next: Session = { pieces: new Map(), heard: new Map(), loudness: new Loudness(), sound: {}, runtime, key, path: file, stamp: before, stop, signal: stop.signal, project, info, video, offset, delays };
      const readable = picture(next, 0, true);
      readable.catch(() => undefined);
      if (project.exact) {
        const probe = { parts: [{ start: 0, end: frames[Math.min(frames.length - 1, 3)] }], mode: 'exact', quality: 'standard', audio: project.audio } as const;
        await making.catch(() => undefined);
        await mkdir(path.join(pieces, id), { recursive: true });
        await previewVideo(next, { ...probe, parts: [...probe.parts] }, path.join(pieces, id, 'probe.mp4')).catch(() => { project.exact = false; });
        await discard(id);
      }
      next.firstFrame = await readable;
      if (before !== await stamp(file) || closed) throw new Error('Source changed');
      stop.signal.throwIfAborted();
      if (!project.exact && !project.copy) throw new IndexProblem('codec');
      indices.delete(cacheId);
      indices.set(cacheId, index);
      while (indices.size > 2 || Array.from(indices.values()).reduce((n, entry) => n + weight(entry), 0) > 64 * 1024 ** 2)
        indices.delete(indices.keys().next().value!);
      const replaced = current;
      replaced?.stop.abort();
      if (replaced) void Promise.allSettled(replaced.pieces.values()).then(() => discard(replaced.project.id));
      current = next;
      // For the list of recent edits; the very first frame is often black.
      void drafts.picture(key).then(async known => {
        if (!known) await drafts.keepPicture(key, await picture(next, frames[Math.floor((frames.length - 1) / 10)], true));
      }).catch(() => undefined);
      job = null;
      outputs = [];
      progress = null;
      return project;
    } catch (error) {
      status.stage = 'failed';
      status.issue = stop.signal.aborted ? 'cancelled' : error instanceof IndexProblem ? error.issue :
        error instanceof Error && ['Wrong source', 'Source changed', 'Missing source'].includes(error.message) ? 'source' : 'unknown';
      stop.abort();
      throw error;
    } finally {
      loader.dispose();
      opening = undefined;
    }
  }
  handle('opening', z.undefined(), () => progress);
  handle('cancel-opening', z.string().uuid(), id => { if (progress?.id === id) opening?.abort(); });
  async function resume(): Promise<VideoProject | 'missing' | null> {
    try {
      if (current) { await unchanged(current); return current.project; }
      await drafts.pending;
      const json = await readFile(last, 'utf8').catch(() => null);
      return json ? await load(filePath.parse(JSON.parse(json).path), true) : null;
    } catch { return 'missing'; }
  }
  handle('resume', z.undefined(), () => restoring ??= resume().finally(() => { restoring = undefined; }));
  handle('pick', z.boolean(), async restore => { const file = await choose(); return file ? load(file, restore) : null; });
  handle('drop', filePath, file => load(file));
  handle('recent', z.undefined(), () => recentEdits(drafts, current?.key, current?.firstFrame));
  handle('reopen', z.object({ key: digest, relink: z.boolean() }).strict(), async ({ key, relink }) => {
    await drafts.pending;
    const file = relink ? await choose() : filePath.parse(JSON.parse(await readFile(drafts.draft(key), 'utf8')).path);
    return file ? load(file, key) : null;
  });
  handle('forget', digest, key => {
    if (key === current?.key) throw new Error('In use');
    return drafts.forget(key);
  });
  handle('save', draft, request => {
    const session = checked(request);
    Object.assign(session.project, { edit: request.edit, audio: request.audio, look: request.look });
    return persist(session);
  });
  handle('frame', z.object({ id: z.string().uuid(), at: z.number().int().nonnegative(), small: z.boolean(), look: lookSchema.optional() }).strict(), async request => {
    const session = await shown(request);
    return picture(session, request.at, request.small, request.look);
  });
  handle('snapshot', z.object({ id: z.string().uuid(), at: z.number().int().nonnegative(), look: lookSchema }).strict(), async request => {
    const session = await shown(request);
    return path.basename(await snapshot(session, request.at, request.look, session.project.directory ?? path.dirname(session.path)));
  });
  handle('capturing', z.undefined(), () => options.capturing());
  handle('peaks', z.object({ id: z.string().uuid(), track: z.number().int().nonnegative(), block: z.number().int().nonnegative() }).strict(), async request => {
    const session = resolve(request.id);
    if (request.block * BLOCK >= total(session.project)) throw new Error('Invalid block');
    await unchanged(session);
    return session.loudness.measure(soundInput(session, request.track, 2), request.block);
  });
  handle('captions', captionRequest, async request => {
    const session = resolve(request.id);
    await unchanged(session);
    const file = request.clear || request.stream !== undefined ? null : await choose();
    if (!request.clear && !file && request.stream === undefined) return null;
    const text = request.clear ? undefined : file ? await readCaptions(file, total(session.project)) : await embeddedText(session, request.stream!);
    await unchanged(session);
    session.project.captions = text;
    await persist(session);
    return text ?? null;
  });
  handle('save-text', textRequest, async request => {
    const session = resolve(request.id);
    const { project } = session;
    if (!project.captions || !valid(project, { audio: null, edit: { ...initialEdit(1), parts: request.parts } })) throw new Error('Invalid captions');
    await unchanged(session);
    return exportText(project.directory ?? path.dirname(session.path), project.name, project.captions, request.parts, request.tempo);
  });
  handle('prepare-transcription', prepareTranscript, request => {
    const session = resolve(request.id);
    const stream = session.info.audio.find(a => a.index === request.track);
    if (!stream) throw new Error('Missing track');
    return studio.prepare({
      file: session.path, ordinal: stream.typeIndex + 1, offset: session.offset, frames: total(session.project),
      current: () => session.project.captions,
      verify: async () => {
        await unchanged(session);
        // Muting a single-track export does not remove the source track from the editor.
        const original = session.project.audio ?? (session.info.audio.length === 1 ? session.info.audio[0].index : null);
        if (original !== request.track || opening || exporting) throw new Error('Project changed');
      },
      write: async captions => {
        const before = session.project.captions;
        session.project.captions = captions;
        try { await persist(session); }
        catch (error) { if (session.project.captions === captions) session.project.captions = before; throw error; }
      },
    });
  });
  handle('accept-transcript', acceptTranscript, request => studio.accept(request));
  handle('source-path', z.string().uuid(), async id => {
    const session = resolve(id);
    await unchanged(session);
    return session.path;
  });
  handle('directory', z.undefined(), async () => {
    const folder = await choose(true);
    if (folder && current) current.project.directory = folder;
    return folder;
  });
  handle('start', draft.extend({ targetBytes: targetBytesSchema.optional(), outputName: z.string().max(256).optional(), scope: z.enum(['all', 'selection', 'split', 'favorites']), mode: z.enum(['exact', 'copy']),
    gif: gifSchema.optional(), quality: z.enum(['standard', 'high']), size: z.literal([...SIZES]), confirmed: z.array(z.array(spanSchema).max(MAX_PARTS)).max(MAX_FILES) }), request => {
    if (opening || exporting) throw new Error('Busy');
    const session = checked(request);
    const { project } = session;
    const { mode, scope, quality, look, size, gif } = request;
    const audio = gif ? null : request.audio;
    const plans = planCuts(request.edit, scope, mode, project.keys, total(project));
    if (!(mode === 'exact' ? project.exact : project.copy) || !plans.length || scopeIssue(scope, request.edit.selection, plans.length) ||
      (gif && (mode === 'copy' || plans.some(plan => savedLength(plan.parts, look) > GIF_SECONDS * RATE))) ||
      (mode === 'copy' && (copyIssue(project, plans, audio) || !isPlain(look) || request.edit.fadeIn || request.edit.fadeOut || (audio !== null && treated(request.edit)) || size !== null)) ||
      JSON.stringify(plans.map(p => p.parts)) !== JSON.stringify(request.confirmed) ||
      plans.some(plan => !validBoundaries(project, plan.parts))) throw new Error('Invalid plan');
    const sizePlan = request.targetBytes ? cutBudget(project, plans, look, size, audio, request.targetBytes) : undefined;
    if (sizePlan && (!sizePlan.ok || gif || mode !== 'exact')) throw new Error('Invalid size budget');
    const names = scope === 'favorites' ? favoriteClips(request.edit) : clips(request.edit);
    const stop = new AbortController();
    const started = Date.now();
    const entry = history.begin(project.name);
    const state: VideoJob = { id: entry.id, running: true, progress: 0, elapsed: 0, total: plans.length, files: [] };
    job = state;
    outputs = [];
    const timer = setInterval(() => { state.elapsed = Math.floor((Date.now() - started) / 1000); }, 500);
    const { edit } = request;
    const starts = scope === 'selection' ? [edit.selection.start] : scope === 'split' || scope === 'favorites' ? names.map(clip => clip.start) : [0];
    const input = { ...session, project: { ...project }, signal: stop.signal };
    const heard = checkExportSource(() => unchanged(session)).then(() =>
      treated(edit) && audio !== null ? session.loudness.prepare(soundInput(input, audio, 2), edit) : null);
    const done = heard.then(sound => exportVideos(input, prober,
      plans.map(({ parts }, i) => ({ gif, budget: sizePlan?.ok ? sizePlan.budget : undefined, whole: { edit, start: starts[i], curve: sound?.curve }, parts, mode, audio, quality, look, size, glue: request.edit.glue, name: scope === 'split' || scope === 'favorites' ? names[i]?.name : undefined })), project.directory ?? path.dirname(session.path), () => unchanged(session), state, request.outputName, entry.report))
      .then(async files => {
        outputs = await entry.check(files);
        state.files = files.map(file => path.basename(file));
        if (!gif && audio !== null && (mode === 'copy' || look.volume > 0)) state.transcription = { id: entry.id, count: plans.length };
        state.progress = 100;
      }).catch(error => {
        Object.assign(state, exportEndState(error, stop.signal));
      })
      .finally(() => { clearInterval(timer); state.elapsed = Math.round((Date.now() - started) / 100) / 10; state.running = false; entry.finish(state); exporting = undefined; });
    exporting = { stop, done };
    return entry.id;
  });
  handle('cancel', z.undefined(), () => { exporting?.stop.abort(); return exporting?.done; });
  handle('status', z.undefined(), () => job);
  handle('exports', z.uuid().optional(), id => history.list(id));
  handle('export-file', fileAction, request => history.act(request));
  handle('reveal', z.number().int().nonnegative(), async index => {
    const file = outputs[index];
    if (!file || await stamp(file.path) !== file.stamp) throw new Error('Missing output');
    shell.showItemInFolder(file.path);
  });
  handle('transcription-files', exportPageSchema, request => history.transcription(request));
  handle('output', z.literal('play'), async () => {
    // Captions are saved beside the videos.
    const videos = outputs.filter(file => /\.(mp4|gif)$/i.test(file.path));
    if (!videos.length) throw new Error('Missing output');
    for (const file of videos) if (await stamp(file.path) !== file.stamp) throw new Error('Missing output');
    if (options.capturing() || await shell.openPath(videos[0].path)) throw new Error('Playback unavailable');
  });
  return { async shutdown() {
    closed = true;
    channels.forEach(c => ipcMain.removeHandler(c));
    indices.clear();
    opening?.abort();
    current?.stop.abort();
    exporting?.stop.abort();
    unserve();
    prober.dispose();
    await Promise.all([drafts.pending, exporting?.done, making.catch(() => undefined)]);
    await discard();
  } };
}
