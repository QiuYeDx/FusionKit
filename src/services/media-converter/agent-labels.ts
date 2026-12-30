import type { AgentLoss, AgentPlan, ConversionSettings } from '@/media-converter/contract';
import { AUDIO_FORMATS } from '@/media-converter/contract';
import { isMacConverter } from '@/pages/Tools/Media/MediaConverter/labels';

export interface MediaConfirmation {
  losses: MediaLossCount[];
  replaces: string[];
  /** For local display only. Execution always uses the main process plan. */
  replacementPaths?: string[];
}

export function mediaConfirmation(plan: Pick<AgentPlan, 'files' | 'directory'>): MediaConfirmation {
  const replaces: string[] = [], replacementPaths: string[] = [];
  for (const file of plan.files) {
    if (!file.replaces.length) continue;
    const source = plan.directory ?? file.path;
    const separator = source.startsWith('/') || !source.includes('\\') ? '/' : '\\';
    const prefix = plan.directory === null
      ? file.path.slice(0, file.path.lastIndexOf(separator) + 1)
      : source.endsWith(separator) ? source : source + separator;
    for (const name of file.replaces) {
      replaces.push(name);
      replacementPaths.push(prefix + name);
    }
  }
  return { losses: countLosses(plan), replaces, ...(replacementPaths.length ? { replacementPaths } : {}) };
}

/** A translate function; keys carry their namespace. */
type T = (key: string, options?: Record<string, unknown>) => string;

/** What the card and the dialog list as lost or made worse: one line per kind, with how many files it concerns. */
export interface MediaLossCount { code: AgentLoss; count: number }
export function countLosses(plan: Pick<AgentPlan, 'files'>): MediaLossCount[] {
  const counts = new Map<AgentLoss, number>();
  for (const file of plan.files) for (const code of file.losses) counts.set(code, (counts.get(code) ?? 0) + 1);
  return [...counts].map(([code, count]) => ({ code, count }));
}

/** The settings as plain values a card, a dialog or the activity record can keep and translate later. */
export function mediaValues(settings: ConversionSettings, directory: string | null, count: number): Record<string, string | number> {
  return {
    count, quality: settings.tier, directory: directory ?? '',
    ...(settings.task === 'compress' ? { codec: settings.codec, maxShortSide: settings.maxShortSide ?? 0 }
      : { format: settings.task === 'convert' ? settings.target : settings.format }),
  };
}

const VIDEO_QUALITY = { quality: 'media:settings.tier.quality', balanced: 'media:settings.tier.balanced', size: 'media:settings.tier.size' } as const;
const AUDIO_QUALITY = { quality: 'media:settings.audio_tier.quality', balanced: 'media:settings.audio_tier.balanced', size: 'media:settings.audio_tier.size' } as const;
const CODEC_NAMES: Record<string, string> = { av1: 'AV1', hevc: 'HEVC', h264: 'H.264' };
const FORMAT_NAMES: Record<string, string> = { mp4: 'MP4', mkv: 'MKV', webm: 'WebM', mov: 'MOV', mp3: 'MP3', m4a: 'M4A (AAC)', opus: 'Opus', flac: 'FLAC', wav: 'WAV', alac: 'M4A (ALAC)' };

/** `mediaValues` in the user's language, for the summary sentences. */
export function mediaSummaryValues(t: T, values: Readonly<Record<string, string | number>>): Record<string, string | number> {
  const format = String(values.format ?? '');
  const audio = format === 'copy' || (AUDIO_FORMATS as readonly string[]).includes(format);
  const tiers = audio ? AUDIO_QUALITY : VIDEO_QUALITY;
  const quality = tiers[values.quality as keyof typeof tiers];
  return {
    ...values,
    quality: quality ? t(quality) : String(values.quality ?? ''),
    codec: CODEC_NAMES[String(values.codec)] ?? '',
    format: format === 'copy' ? t('media:settings.extract_copy') : FORMAT_NAMES[format] ?? format,
    resolution: values.maxShortSide ? t('media:agent.resolution', { size: values.maxShortSide }) : t('media:agent.resolution_original'),
    location: values.directory ? t('media:agent.location_directory', { directory: values.directory }) : t('media:agent.location_source'),
  };
}

export const mediaLossText = (t: T, { code, count }: MediaLossCount): string =>
  t('media:agent.loss_line', { loss: t(`media:agent.loss.${code}`), count });

/** Which files go to the Recycle Bin, or the Trash on a Mac. */
export const replaceWarningKey = () => isMacConverter() ? 'media:agent.replace_warning_mac' as const : 'media:agent.replace_warning' as const;
