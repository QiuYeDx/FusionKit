import type { Measured } from "../audio-editor/contract";
import type { Edit, Span } from "../audio-editor/timeline";
import type { Tempo } from "./pace";
import type { Gif, Look, Picture, Size } from "./look";
import type { Captions, Index, Mode, Scope } from "./timeline";

export type Choice = { copy?: boolean; coverage?: Span; index: number; label: string };
export type CaptionRequest = { id: string; stream?: number; clear?: boolean };
export type TextApi = {
  /** Where the open file is, to have it transcribed: Subtitle Studio takes paths. */
  sourcePath(id: string): Promise<string>;
  captions(request: CaptionRequest): Promise<Captions | null>;
  saveText(request: { id: string; parts: Span[]; tempo?: Tempo }): Promise<string[]>;
};
/** An edit kept from before. `key` names its source by content, `folder` is only the name of the folder it was in. */
export type Recent = { key: string; name: string; folder: string; at: number; frames: number; current: boolean; missing: boolean; picture?: string };
export type RecentApi<Project> = {
  /** Opens a file another tool of the application saved. */
  open(path: string): Promise<Project>;
  recent(): Promise<Recent[]>;
  /** With `relink`, the user shows where the file is now. Null if they did not. */
  reopen(request: { key: string; relink: boolean }): Promise<Project | null>;
  forget(key: string): Promise<void>;
};
export type VideoState = { edit: Edit; audio: number | null; look: Look };
/** `width` and `height` are those of the picture as a player shows it. */
export type VideoProject = Index & VideoState & Picture & {
  id: string; name: string; codec: string; hdr: string;
  /** Where the page reads the video: `source` below it is the file, `piece/<track>/<n>` a part made for playing. */
  media: string;
  /** The time of the first frame in the file, in frames; its sound may begin earlier. */
  offset: number;
  unsafeKeys: number[];
  vfr: boolean; fps: number; exact: boolean; copy: boolean; chapters: number;
  audioTracks: Choice[]; subtitles: Choice[]; embedded: number;
  captions?: Captions; directory?: string;
};
export type VideoDraft = VideoState & { id: string };
export type ExportRequest = VideoDraft & { mode: Mode; scope: Scope; confirmed: Span[][]; quality: "standard" | "high"; size: Size;
  /** Moving pictures instead of videos. */
  gif?: Gif };
export type ExportBatch = { id: string; count: number };
export type ExportReason = "space" | "directory" | "source" | "size" | "runtime" | "encoding" | "verification" | "publish" | "published" | "unknown";
export type ExportProblem = { reason: ExportReason; piece?: number };
export type ExportPage = { id: string; indices: number[] };
export interface ExportTranscriptionApi {
  transcriptionFiles(request: ExportPage): Promise<(string | null)[]>;
}
export type VideoJob = { progress: number; total: number; files: string[]; running: boolean; cancelled?: boolean; failure?: boolean; elapsed: number; transcription?: ExportBatch; problem?: ExportProblem };
export interface TrimmerApi extends TextApi, RecentApi<VideoProject>, ExportTranscriptionApi {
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
  /** A recording is running, which would record what is played. */
  capturing(): Promise<boolean>;
  directory(): Promise<string | null>;
  start(request: ExportRequest): Promise<void>;
  status(): Promise<VideoJob | null>;
  cancel(): Promise<void>;
  reveal(index: number): Promise<void>;
  output(action: "play"): Promise<void>;
}
