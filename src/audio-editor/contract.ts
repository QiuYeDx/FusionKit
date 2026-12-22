import type { RecordingFormat } from "../audio-recorder/contract";
import type { TextApi } from "../media-editing/contract";
import type { Captions } from "../media-editing/timeline";
import type { Edit, Span } from "./timeline";

export type Track = { clock?: { origin: number; start: number; end: number }; index: number; label: string; codec: string; frames: number; channels: number; sampleRate: number };
export type Project = { stemFrames?: Record<"input" | "system", number>; unlinked?: boolean; captions?: Captions; mix?: { system: number; input: number }; id: string; name: string; tracks: Track[]; video: boolean; directory?: string; track: number | null; edit: Edit | null };
export type Source = { id: string; track: number };
export type Draft = Source & { edit: Edit };
export type Format = RecordingFormat;
/** The whole edit in one file, the selection, or a file for each clip. */
export const SCOPES = ["all", "selection", "clips"] as const;
export type Scope = typeof SCOPES[number];
export type Job = { progress: number; files?: string[]; failure?: boolean; cancelled?: boolean };
export type OutputAction = "play" | "reveal" | "transcribe" | "convert";
export interface EditorApi extends TextApi {
  supported: boolean;
  resume(): Promise<Project | "missing" | null>;
  pick(relink: boolean): Promise<Project | null>;
  drop(file: File): Promise<Project>;
  recording(id: string): Promise<Project>;
  save(request: Draft): Promise<void>;
  peaks(request: Source & { block: number; role?: "system" | "input" }): Promise<number[]>;
  preview(request: Draft & Span): Promise<Uint8Array | "recording">;
  stopPreview(): Promise<void>;
  directory(): Promise<string | null>;
  exportCopy(request: Draft & { scope: Scope; format: Format; bitrate: number }): Promise<void>;
  status(): Promise<Job | null>;
  cancel(): Promise<void>;
  output(action: OutputAction): Promise<{ paths?: string[]; itemId?: string }>;
}
