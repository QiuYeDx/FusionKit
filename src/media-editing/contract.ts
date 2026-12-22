import type { Measured } from "../audio-editor/contract";
import type { Edit, Span } from "../audio-editor/timeline";
import type { Look, Picture, Size } from "./look";
import type { Captions, Index, Mode, Scope } from "./timeline";

export type Choice = { copy?: boolean; coverage?: Span; index: number; label: string };
export type CaptionRequest = { id: string; stream?: number; clear?: boolean };
export type TextApi = {
  captions(request: CaptionRequest): Promise<Captions | null>;
  saveText(request: { id: string; parts: Span[]; speed?: number }): Promise<string[]>;
};
export type VideoState = { edit: Edit; audio: number | null; look: Look };
/** `width` and `height` are those of the picture as a player shows it. */
export type VideoProject = Index & VideoState & Picture & {
  id: string; name: string; codec: string; hdr: string;
  unsafeKeys: number[];
  vfr: boolean; fps: number; exact: boolean; copy: boolean; chapters: number;
  audioTracks: Choice[]; subtitles: Choice[]; embedded: number;
  captions?: Captions; directory?: string;
};
export type VideoDraft = VideoState & { id: string };
export type ExportRequest = VideoDraft & { mode: Mode; scope: Scope; confirmed: Span[][]; quality: "standard" | "high"; size: Size };
export type VideoJob = { progress: number; total: number; files: string[]; running: boolean; cancelled?: boolean; failure?: boolean; elapsed: number };
export interface TrimmerApi extends TextApi {
  supported: boolean;
  resume(): Promise<VideoProject | "missing" | null>;
  pick(relink: boolean): Promise<VideoProject | null>;
  drop(file: File): Promise<VideoProject>;
  save(request: VideoDraft): Promise<void>;
  frame(request: { id: string; at: number; small: boolean; look?: Look }): Promise<string>;
  /** Saves one frame as a picture, with the crop and turn of the edit. Answers with its file name. */
  snapshot(request: { id: string; at: number; look: Look }): Promise<string>;
  /** The sound of one block of a track, on the clock of the picture. */
  peaks(request: { id: string; track: number; block: number }): Promise<Measured>;
  preview(request: VideoDraft & Span): Promise<Uint8Array | "recording">;
  stopPreview(): Promise<void>;
  directory(): Promise<string | null>;
  start(request: ExportRequest): Promise<void>;
  status(): Promise<VideoJob | null>;
  cancel(): Promise<void>;
  reveal(index: number): Promise<void>;
}
