import type { AudioStreamInfo, ExtractAudioSettings } from "./contract";

export function matchingTracks(audio: AudioStreamInfo[], rule: ExtractAudioSettings["selection"]) {
  if (!rule) return [];
  if (rule.kind === "indices") {
    const wanted = new Set(rule.indices);
    const picked = audio.filter(track => wanted.has(track.index));
    return picked.length === rule.indices.length ? picked : [];
  }
  if (!rule.language && !rule.channels) return [];
  return audio.filter(track => (!rule.language || (track.language || "und").toLowerCase() === rule.language.toLowerCase())
    && (!rule.channels || track.channels === rule.channels));
}

/** Ambiguous language/channel matches stay in the queue for explicit selection. */
export function selectedTracks(audio: AudioStreamInfo[], settings: ExtractAudioSettings) {
  if (!settings.selection) return settings.allTracks ? audio : [audio.find(a => a.default) ?? audio[0]].filter(Boolean);
  if (settings.allTracks) return [];
  const found = matchingTracks(audio, settings.selection);
  return settings.selection.kind === "indices" || found.length === 1 ? found : [];
}
