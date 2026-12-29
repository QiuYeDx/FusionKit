import { duration, length, RATE, slice, type Edit, type Span } from "../audio-editor/timeline";
import { lowerBound, mergeSpans } from "./timeline";
import { calculateBudget, type SizeResult } from "../media-converter/size-target";
import { outputSize, type Look, type Size } from "./look";
import { savedLength } from "./pace";
import type { VideoProject } from "./contract";

/** Budget just the one MP4 being rendered, including its tempo changes and final crop. */
export function cutBudget(project: Pick<VideoProject, "frames" | "width" | "height" | "aspect" | "hdr" | "exact">,
  plans: { parts: Span[] }[], look: Look, size: Size, audio: number | null, bytes: number): SizeResult {
  if (!project.exact || project.hdr !== "none" || plans.length !== 1 || audio === null) return { ok: false, reason: "unsupported" };
  const { parts } = plans[0];
  const seconds = savedLength(parts, look) / RATE;
  const frames = parts.reduce((n, p) => n + lowerBound(project.frames, p.end) - lowerBound(project.frames, p.start), 0);
  const { width, height } = outputSize(look, project, size);
  // Exact cuts retain the existing 192 kb/s AAC track, without a second lossy handoff.
  return calculateBudget(bytes, seconds, width * height * frames / seconds, 192_000);
}

export function scopeIssue(scope: "all" | "selection" | "clips" | "split" | "favorites", selection: Span, pieces: number) {
  if (scope === "selection" && length(selection) <= 0) return "selection";
  if (scope === "favorites" && pieces < 1) return "favorites";
  if ((scope === "clips" || scope === "split") && pieces < 2) return "pieces";
  return null;
}

type Role = "system" | "input";
type Stems = NonNullable<Edit["stems"]>;
export type Solo = { role: Role; before: Record<Role, boolean> };

/** Only an explicit solo action in this session has a known previous mix. */
export function toggleSolo(stems: Stems, role: Role, active?: Solo): { stems: Stems; solo?: Solo } {
  const before = active?.before ?? { system: stems.system.muted, input: stems.input.muted };
  const restore = active?.role === role;
  return {
    stems: {
      system: { ...stems.system, muted: restore ? before.system : role !== "system" },
      input: { ...stems.input, muted: restore ? before.input : role !== "input" },
    },
    solo: restore ? undefined : { role, before },
  };
}

// Muted spans, gain changes and short stems are in source coordinates, even after cuts.
function includedFrames(parts: Span[], muted: Span[], end: number) {
  let audible = 0, j = 0;
  for (const part of parts) {
    const last = Math.min(end, part.end);
    if (last <= part.start) continue;
    audible += last - part.start;
    while (j < muted.length && muted[j].end <= part.start) j++;
    for (let k = j; k < muted.length && muted[k].start < last; k++) {
      audible -= Math.min(last, muted[k].end) - Math.max(part.start, muted[k].start);
    }
  }
  return audible;
}

/** Describes the routing of the actual export, without inferring silence from samples. */
export function exportMix(edit: Edit, selectionOnly: boolean, stemFrames?: Record<Role, number>) {
  if (!edit.stems) return null;
  const parts = selectionOnly ? slice(edit.parts, edit.selection.start, edit.selection.end) : edit.parts;
  const total = duration(parts);
  const silent = edit.levels.filter(level => !level.gain);
  let partial = false;
  const contribution = (role: Role) => {
    const stem = edit.stems![role];
    if (edit.muted || !edit.gain || stem.muted || !stem.gain) return 0;
    const frames = includedFrames(parts, mergeSpans([...stem.silence, ...silent]), stemFrames?.[role] ?? Infinity);
    if (frames < total) partial = true;
    return frames;
  };
  const system = contribution("system"), input = contribution("input");
  const route = system && input ? "both" : system ? "system" : input ? "input" : "none";
  return { route, partial } as const;
}
