import { z } from 'zod';
import {
  AGENT_MEDIA_LIMITS, AUDIO_FORMATS, COMPRESS_CODECS, MAX_SHORT_SIDES, TIERS, VIDEO_CONTAINERS, itemIdSchema,
  type AgentSettings, type MaxShortSide,
} from './contract';

/**
 * The media tools' arguments, shared by the assistant and external agents (R-AGENT-03). They name
 * what the page offers and nothing else: no ffmpeg argument, encoder name, bit rate or CRF exists here.
 */

const ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/;
export const mediaPathSchema = z.string().min(1).max(4096).refine(value => !value.includes('\0'), 'A path cannot contain NUL.')
  .refine(value => ABSOLUTE.test(value), 'Give an absolute path.')
  // `typed folder/../elsewhere` would look like a path inside the folder the user typed.
  .refine(value => !value.split(/[\\/]/).some(part => part === '..' || part === '.'), 'A path cannot contain . or .. segments.');
export const mediaPathsSchema = z.array(mediaPathSchema).min(1).max(AGENT_MEDIA_LIMITS.paths);

export const AGENT_MEDIA_TASKS = ['compress', 'convert', 'extract_audio'] as const;
export type AgentMediaTask = (typeof AGENT_MEDIA_TASKS)[number];
const FORMATS = ['copy', ...VIDEO_CONTAINERS, ...AUDIO_FORMATS] as const;

const conversionFields = z.object({
  task: z.enum(AGENT_MEDIA_TASKS).describe('compress = smaller video; convert = another format; extract_audio = the sound of a video or audio file.'),
  paths: mediaPathsSchema.describe('Absolute file or folder paths.'),
  recursive: z.boolean().default(false).describe('Include the subfolders of folders.'),
  quality: z.enum(TIERS).optional().describe('quality = best picture or sound; balanced; size = smallest file.'),
  codec: z.enum(['auto', ...COMPRESS_CODECS]).optional().describe('compress only. auto = HEVC when this computer encodes it in hardware, else H.264; h264 plays everywhere; av1 is smallest but slow and older Apple devices cannot play it.'),
  container: z.enum(['auto', 'mp4', 'mkv']).optional().describe('compress only. auto = MP4, or MKV when the subtitles need it.'),
  maxShortSide: z.literal(MAX_SHORT_SIDES).optional().describe('compress only. Shrink to this short side in pixels (1080 = 1080p); never enlarges. Leave out to keep the resolution.'),
  format: z.enum(FORMATS).optional().describe('convert (required): mp4, mkv, webm, mov, mp3, m4a, opus, flac, wav, alac. extract_audio: copy (the original track, lossless) or an audio format.'),
  allTracks: z.boolean().optional().describe('extract_audio only. One file per audio track instead of the default track.'),
  outputDirectory: mediaPathSchema.optional().describe('An existing absolute folder; by default each output goes next to its file.'),
  conflict: z.enum(['indexed', 'overwrite']).default('indexed').describe('When the output name exists: indexed adds a number; overwrite moves the old file to the recycle bin or Trash and replaces it.'),
}).strict();
type ConversionFields = z.output<typeof conversionFields>;

const APPLIES: Partial<Record<keyof ConversionFields, readonly AgentMediaTask[]>> = {
  codec: ['compress'], container: ['compress'], maxShortSide: ['compress'], format: ['convert', 'extract_audio'], allTracks: ['extract_audio'],
};
const isAudioFormat = (format: string | undefined) => format === 'copy' || (AUDIO_FORMATS as readonly string[]).includes(format ?? '');

/** An argument the task has no use for is refused by name, so a caller never believes it applied. */
export const mediaConversionSchema = conversionFields.superRefine((value, context) => {
  for (const [field, tasks] of Object.entries(APPLIES) as [keyof ConversionFields, readonly AgentMediaTask[]][]) {
    if (value[field] !== undefined && !tasks.includes(value.task)) context.addIssue({ code: 'custom', path: [field], message: `Only for ${tasks.join(' or ')}.` });
  }
  if (value.task === 'convert' && (value.format === undefined || value.format === 'copy')) context.addIssue({ code: 'custom', path: ['format'], message: 'convert needs a target format.' });
  if (value.task === 'extract_audio' && value.format !== undefined && !isAudioFormat(value.format)) context.addIssue({ code: 'custom', path: ['format'], message: 'extract_audio needs copy or an audio format.' });
});
export type MediaConversionInput = z.output<typeof mediaConversionSchema>;

export const mediaInspectSchema = z.object({ paths: mediaPathsSchema.describe('Absolute file or folder paths.'), recursive: z.boolean().default(false) }).strict();
export type MediaInspectInput = z.output<typeof mediaInspectSchema>;
export const mediaTasksSchema = z.object({
  taskIds: z.array(itemIdSchema).min(1).max(AGENT_MEDIA_LIMITS.taskIds).optional().describe('Only these tasks; leave out to list all, the latest first.'),
  status: z.enum(['all', 'active', 'finished']).default('all').describe('active = waiting or running.'),
  offset: z.number().int().min(0).max(100_000).default(0),
  limit: z.number().int().min(1).max(AGENT_MEDIA_LIMITS.taskPage).default(20),
}).strict();
export type MediaTasksInput = z.output<typeof mediaTasksSchema>;
export const mediaCancelSchema = z.object({ taskId: itemIdSchema.describe('A task id an agent got when it started the conversion.') }).strict();

/** What an argument that was left out means. The page's settings for the assistant, the product's for external agents. */
export interface MediaConversionDefaults {
  compress: Omit<Extract<AgentSettings, { task: 'compress' }>, 'task'>;
  convert: Omit<Extract<AgentSettings, { task: 'convert' }>, 'task' | 'target'>;
  extract: Omit<Extract<AgentSettings, { task: 'extract-audio' }>, 'task'>;
}
export const PRODUCT_MEDIA_DEFAULTS: MediaConversionDefaults = {
  compress: { tier: 'balanced', codec: 'auto', container: 'auto', maxShortSide: null, useGpuForAv1: false, discardIfNotSmaller: true },
  convert: { preferRemux: true, tier: 'balanced' },
  extract: { format: 'copy', tier: 'balanced', allTracks: false },
};

export function toAgentSettings(input: MediaConversionInput, defaults: MediaConversionDefaults = PRODUCT_MEDIA_DEFAULTS): AgentSettings {
  switch (input.task) {
    case 'compress': {
      const base = defaults.compress;
      const codec = input.codec ?? base.codec;
      // Page-only choices (per-file size and track selections) never cross the agent boundary.
      return { discardIfNotSmaller: base.discardIfNotSmaller, task: 'compress', tier: input.quality ?? base.tier, codec, container: input.container ?? base.container,
        maxShortSide: (input.maxShortSide as MaxShortSide | undefined) ?? base.maxShortSide, useGpuForAv1: codec === 'av1' && base.useGpuForAv1 };
    }
    case 'convert':
      return { ...defaults.convert, task: 'convert', target: input.format as Extract<AgentSettings, { task: 'convert' }>['target'], tier: input.quality ?? defaults.convert.tier };
    case 'extract_audio':
      return { task: 'extract-audio', format: (input.format as Extract<AgentSettings, { task: 'extract-audio' }>['format'] | undefined) ?? defaults.extract.format,
        tier: input.quality ?? defaults.extract.tier, allTracks: input.allTracks ?? defaults.extract.allTracks };
  }
}

export const agentTaskName = (task: AgentSettings['task']): AgentMediaTask => task === 'extract-audio' ? 'extract_audio' : task;
