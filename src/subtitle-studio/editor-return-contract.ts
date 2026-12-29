/** Shared wire types only. Project keys, file receipts and caption text stay in main. */
export type EditorInvitation = { tool: "audio" | "video"; token: string; ordinal: number };
export type ReturnRequest = {
  token: string; documentId: string; revision: number; translation?: string; confirmation?: string;
};
export type ReturnAnswer =
  | { kind: "review"; confirmation: string; replaces: boolean; lines: number; skipped: number }
  | { kind: "applied" }
  | { kind: "error"; reason: "source" | "track" | "revision" | "translation" | "timing" | "write" };
