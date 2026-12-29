import { CAPTURE_SAMPLE_RATE, RECORDER_LIMITS, roles, type LevelEvent, type Mix, type Role, type StartRequest, type StorageBudget } from "./contract";

type Choice = Pick<StartRequest, "channels" | "format" | "bitrateKbps" | "mix" | "maxDurationMin" | "partMinutes">;

/** Include both the pending file and a possible exclusive copy on volumes without hard links. */
export function recordingTime(budget: StorageBudget | null, choice: Choice) {
  const pcm = CAPTURE_SAMPLE_RATE * 2 * (choice.mix ? 2 : choice.channels ?? 2);
  const perFile = choice.partMinutes ? choice.partMinutes * 60 : Math.floor(RECORDER_LIMITS.maxSpoolBytes / pcm);
  if (!budget) return { perFile, seconds: null };
  const spool = pcm * (choice.mix ? 3 : 1);
  const mix = choice.format === "wav" ? pcm : choice.format === "flac" ? pcm * 1.05 : choice.bitrateKbps * 125 * 1.1;
  const final = mix * 2 + (choice.mix?.keepTracks ? pcm * 2 : 0);
  const free = (bytes: number) => Math.max(0, bytes - RECORDER_LIMITS.stopDiskBytes);
  const disk = budget.shared ? free(Math.min(budget.temporary, budget.destination)) / (spool + final)
    : Math.min(free(budget.temporary) / spool, free(budget.destination) / final);
  const seconds = Math.floor(Math.min(disk, choice.partMinutes ? Infinity : perFile, choice.maxDurationMin ? choice.maxDurationMin * 60 : Infinity));
  return { perFile, seconds };
}

export type RecorderAlert = { kind: "missing" | "quiet" | "clipped"; role?: Role; seconds: number };
const MIN_PEAK = 0.008;

/** Uses recorded time, never wall time spent paused, waiting, or checking devices. */
export class SignalWatch {
  private since = new Map<string, number>();
  reset() { this.since.clear(); }
  update(event: LevelEvent, mix?: Mix, inputOnly = false): RecorderAlert[] {
    const notices: RecorderAlert[] = [];
    const observe = (kind: RecorderAlert["kind"], role: Role | undefined, active: boolean, threshold: number) => {
      const key = kind + role;
      if (!active) { this.since.delete(key); return; }
      const start = this.since.get(key) ?? event.recordedMs;
      this.since.set(key, start);
      const seconds = Math.floor((event.recordedMs - start) / 1000);
      if (seconds >= threshold) notices.push({ kind, role, seconds });
    };
    for (const [i, role] of roles.entries()) {
      const enabled = mix ? mix[role] > 0 : role === (inputOnly ? "input" : "system");
      const missing = !!((event.dual?.missing ?? 0) & (1 << i));
      const peak = event.dual?.[role] ?? Math.max(...event.peak);
      observe("missing", role, enabled && missing, 1);
      observe("quiet", role, enabled && !missing && peak < MIN_PEAK, 15);
    }
    observe("clipped", undefined, event.dual?.clipped ?? Math.max(...event.peak) >= 0.9999, 2);
    return notices.sort((a, b) => Number(a.kind === "quiet") - Number(b.kind === "quiet"));
  }
}

export type InputCheck = { system: number; input: number; missing: number; clipped: boolean };
export function accumulateCheck(known: InputCheck | null, block: NonNullable<LevelEvent["dual"]>): InputCheck {
  return {
    system: Math.max(known?.system ?? 0, block.system), input: Math.max(known?.input ?? 0, block.input),
    missing: (known?.missing ?? 0) | block.missing, clipped: !!known?.clipped || block.clipped,
  };
}
export const signalSeen = (value: number) => value >= MIN_PEAK;
