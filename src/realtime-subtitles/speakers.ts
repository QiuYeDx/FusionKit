/** Numbers are local to this session. The provider's identifiers and user names never reach the translator. */
export interface Speaker { id: number; name?: string }
export interface Attribution { speaker?: Speaker; channel?: 'MIC' | 'SYS' }

export const MAX_SPEAKERS = 256;
export const SPEAKER_COLORS = ['#6cd9ff', '#ff9cc4', '#ffd371', '#7deab2', '#c3acff', '#ffab7c', '#8eb2ff', '#d2e87e'];
export const SPEAKER_INK = ['#036585', '#a02b61', '#855700', '#096347', '#6742ad', '#a54112', '#2353a7', '#546720'];

/** A…Z, AA… No meaning inferred from the shape of an upstream ID. */
export function speakerLetter(id: number) {
  let label = '';
  for (let n = id; n > 0; n = Math.floor((n - 1) / 26)) label = String.fromCharCode(65 + (n - 1) % 26) + label;
  return label;
}
export function speakerLabel({ speaker, channel }: Attribution) {
  return [channel, speaker && (speaker.name || speakerLetter(speaker.id))].filter(Boolean).join(' · ');
}
export function withSpeaker(unit: Attribution, text: string) {
  const label = speakerLabel(unit);
  return label ? `[${label}] ${text}` : text;
}

export function speakerPalette(unit: Attribution) {
  const index = unit.speaker ? (unit.speaker.id - 1) % SPEAKER_COLORS.length : unit.channel === 'MIC' ? 3 : 0;
  return { light: SPEAKER_COLORS[index], dark: SPEAKER_INK[index] };
}

/** A new recognition task can reuse an old number for a different person. */
export class SpeakerRoster {
  readonly #assigned = new Map<string, number>();
  readonly #speakers = new Map<number, Speaker>();
  get(id: number) { return this.#speakers.get(id); }
  create(name?: string) {
    if (this.#speakers.size >= MAX_SPEAKERS) return;
    const id = this.#speakers.size + 1;
    return this.rename(id, name ?? '');
  }
  rename(id: number, name: string) {
    const speaker = name ? { id, name } : { id };
    this.#speakers.set(id, speaker);
    return speaker;
  }
  resolve(epoch: number, providerId: string) {
    const key = `${epoch}:${providerId}`;
    const id = this.#assigned.get(key);
    if (id) return this.get(id);
    const fresh = this.create();
    if (fresh) this.#assigned.set(key, fresh.id);
    return fresh;
  }
}
