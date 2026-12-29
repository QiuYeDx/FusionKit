import type { RecordingFormat } from "../audio-recorder/contract";
import type { ExportBatch, ExportProblem, ExportHistoryApi, RecentApi, TextApi } from "../media-editing/contract";
import type { Captions } from "../media-editing/timeline";
import type { Edit, Span } from "./timeline";

export type Track = { clock?: { origin: number; start: number; end: number }; index: number; label: string; codec: string; frames: number; channels: number; sampleRate: number };
/** `marks`: moments of the source marked while it was recorded. */
export type Project = { marks?: number[]; markLabels?: string[]; stemFrames?: Record<"input" | "system", number>; unlinked?: boolean; captions?: Captions; mix?: { system: number; input: number }; id: string; name: string; tracks: Track[]; video: boolean; directory?: string; track: number | null; edit: Edit | null };
export type Source = { id: string; track: number };
export type Draft = Source & { edit: Edit };
export type Format = RecordingFormat;
/** The whole edit in one file, the selection, or a file for each clip. */
export const SCOPES = ["all", "selection", "clips"] as const;
export type Scope = typeof SCOPES[number];
export type Job = { id?: string; progress: number; files?: string[]; failure?: boolean; cancelled?: boolean; transcription?: ExportBatch; problem?: ExportProblem };
export type OutputAction = "play" | "reveal" | "convert";
/** The highest sample of every 10 ms, 0 to 1, and the weighted power of every 100 ms (see `loudness.ts`). */
export interface Measured { peaks: number[]; power: number[] }
export const MAX_AUDIO_VERSIONS = 20;
export type AudioVersion = { id: string; name: string; at: number; captions: boolean };
export interface EditorApi extends TextApi, RecentApi<Project>, ExportHistoryApi {
  supported: boolean;
  resume(): Promise<Project | "missing" | null>;
  pick(relink: boolean): Promise<Project | null>;
  drop(file: File): Promise<Project>;
  /** `marks` in ms, as the recorder lists them. */
  recording(id: string, marks?: number[], markLabels?: string[]): Promise<Project>;
  save(request: Draft): Promise<void>;
  versions(source: Source): Promise<AudioVersion[]>;
  createVersion(request: Draft & { name: string }): Promise<AudioVersion>;
  restoreVersion(request: Source & { version: string }): Promise<{ edit: Edit; captions?: Captions }>;
  removeVersion(request: Source & { version: string }): Promise<void>;
  /** Of one block of the source. With `denoise`, as it looks after noise reduction. */
  peaks(request: Source & { block: number; role?: "system" | "input"; denoise?: Edit["denoise"] }): Promise<Measured>;
  preview(request: Draft & Span & { selectionEdges?: true }): Promise<Uint8Array | "recording">;
  stopPreview(): Promise<void>;
  directory(): Promise<string | null>;
  exportCopy(request: Draft & { outputName?: string; scope: Scope; format: Format; bitrate: number }): Promise<string>;
  status(): Promise<Job | null>;
  cancel(): Promise<void>;
  output(action: OutputAction): Promise<{ itemId?: string }>;
}
