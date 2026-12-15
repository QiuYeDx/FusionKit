import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import type { RuntimeFailureCode } from '../../../../src/media-converter/contract';
import type { LocalSubtitleResourceEnvironment } from '../../subtitle-studio/transcription/native/resource-path';

/**
 * The converter's own ffmpeg and ffprobe on macOS (module-engine design §11, R-ENGINE-09). The
 * transcription runtime there only writes WAV, so `scripts/media-tools/build-macos-arm64.mjs`
 * builds a second pair that encodes video. Both files are checked against the manifest the build
 * wrote beside them before the first use, as the Windows runtime is against its own.
 */

/** Where a source checkout and an installed application keep them. */
export const MEDIA_TOOLS_LOCATION = Object.freeze({ development: 'build/media-tools-resources/media-tools', packaged: 'media-tools' });
export const MEDIA_TOOLS_VERSION = '8.1.2';
const MANIFEST_MAX_BYTES = 64 * 1024;

const fileSchema = z.strictObject({ byteSize: z.number().int().min(1).max(512 * 1024 * 1024), sha256: z.string().regex(/^[0-9a-f]{64}$/) });
/** What the application needs of `manifest.json`; the sources and build flags in it are for the record. */
const manifestSchema = z.object({
  schemaVersion: z.literal(1), component: z.literal('fusionkit-media-tools'), version: z.string().min(1).max(32),
  platform: z.literal('darwin'), arch: z.literal('arm64'), license: z.literal('LGPL-2.1-or-later'),
  tools: z.strictObject({ ffmpeg: fileSchema, ffprobe: fileSchema }),
});

export class MediaToolsError extends Error {
  constructor(readonly code: RuntimeFailureCode, message: string) {
    super(message);
    this.name = 'MediaToolsError';
  }
}

export interface VerifiedMediaTools {
  readonly ffmpeg: string;
  readonly ffprobe: string;
  readonly version: string;
  /** sha256 of the manifest. */
  readonly generation: string;
}

export function mediaToolsDirectory(environment: LocalSubtitleResourceEnvironment): string {
  return environment.mode === 'packaged' ? path.join(environment.resourcesPath, MEDIA_TOOLS_LOCATION.packaged) : path.join(environment.appRoot, MEDIA_TOOLS_LOCATION.development);
}

async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

/** Throws {@link MediaToolsError}: `platform_unsupported`, `runtime_missing` or `runtime_invalid`. */
export async function verifyMediaTools(environment: LocalSubtitleResourceEnvironment): Promise<VerifiedMediaTools> {
  if ((environment.platform ?? process.platform) !== 'darwin' || (environment.arch ?? process.arch) !== 'arm64') {
    throw new MediaToolsError('platform_unsupported', 'These media tools are for Macs with Apple silicon.');
  }
  const directory = mediaToolsDirectory(environment);
  const manifestPath = path.join(directory, 'manifest.json');
  let text: string;
  try {
    const stats = await lstat(manifestPath);
    if (!stats.isFile() || stats.size > MANIFEST_MAX_BYTES) throw new MediaToolsError('runtime_invalid', 'The media tools manifest is not a plain file.');
    text = await readFile(manifestPath, 'utf8');
  } catch (error) {
    if (error instanceof MediaToolsError) throw error;
    throw new MediaToolsError('runtime_missing', 'The media tools are not installed.');
  }
  let manifest: z.infer<typeof manifestSchema>;
  try { manifest = manifestSchema.parse(JSON.parse(text)); }
  catch { throw new MediaToolsError('runtime_invalid', 'The media tools manifest is invalid.'); }
  const root = await realpath(directory);
  const check = async (tool: 'ffmpeg' | 'ffprobe') => {
    const file = path.join(root, tool);
    const stats = await lstat(file).catch(() => null);
    if (!stats) throw new MediaToolsError('runtime_missing', `The bundled ${tool} is missing.`);
    if (!stats.isFile() || stats.size !== manifest.tools[tool].byteSize || await sha256(file) !== manifest.tools[tool].sha256) {
      throw new MediaToolsError('runtime_invalid', `The bundled ${tool} is not the one that was built.`);
    }
    return file;
  };
  const [ffmpeg, ffprobe] = await Promise.all([check('ffmpeg'), check('ffprobe')]);
  return Object.freeze({ ffmpeg, ffprobe, version: manifest.version, generation: createHash('sha256').update(text).digest('hex') });
}

// ── Left-over processes ────────────────────────────────────────────────────────────────────────

export interface OrphanDependencies {
  /** `ps -axo pid=,ppid=,command=`. */
  list?: () => Promise<string>;
  kill?: (pid: number) => void;
}

const listProcesses = () => new Promise<string>((resolve, reject) => {
  execFile('/bin/ps', ['-axww', '-o', 'pid=,ppid=,command='], { timeout: 10_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => error ? reject(error) : resolve(stdout));
});

/** The processes of `ps` that run exactly this ffmpeg and whose parent is gone (launchd adopted them). */
export function orphanedTools(listing: string, ffmpeg: string): number[] {
  return listing.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return match && match[2] === '1' && match[3].startsWith(`${ffmpeg} `) ? [Number(match[1])] : [];
  });
}

/**
 * Ends the encodes an application that crashed left running. Windows ends them with the
 * application; macOS lets them go on, writing a partial the startup cleanup is about to delete.
 * Only this copy's own ffmpeg without a living parent is ended, so no other ffmpeg is touched.
 */
export async function endOrphanedTools(environment: LocalSubtitleResourceEnvironment, dependencies: OrphanDependencies = {}): Promise<number> {
  const directory = await realpath(mediaToolsDirectory(environment)).catch(() => null);
  if (directory === null) return 0;
  const kill = dependencies.kill ?? (pid => process.kill(pid, 'SIGKILL'));
  let ended = 0;
  for (const pid of orphanedTools(await (dependencies.list ?? listProcesses)(), path.join(directory, 'ffmpeg'))) {
    try { kill(pid); ended++; } catch { /* It ended by itself. */ }
  }
  return ended;
}
