import { STUDIO_TRANSCRIPTION_MAX_FILES, STUDIO_TRANSCRIPTION_PATH_LIMIT } from "../subtitle-studio/transcription/task-contract";
import type { MediaAdmission, StudioTranscriptionController } from "../services/subtitle-studio/transcription-controller";
import type { ExportBatch, ExportTranscriptionApi } from "./contract";

type Studio = Pick<StudioTranscriptionController, "addMediaFiles"> & {
  getState(): { drafts: readonly unknown[]; selecting: boolean; submitting: boolean };
};

export type TransferState = {
  added: number; existing: number; failed: number; pending: number;
  busy: boolean; blocked?: "full" | "busy" | "changed";
};

/** Only indices and outcomes survive page navigation. Every retry rechecks the files in main. */
export class ExportTransfer {
  private readonly outcomes: MediaAdmission[];
  private readonly listeners = new Set<() => void>();
  private state: TransferState;
  constructor(readonly batch: ExportBatch) {
    this.outcomes = Array(batch.count).fill("pending");
    this.state = { added: 0, existing: 0, failed: 0, pending: batch.count, busy: false };
  }
  getState = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private update(busy: boolean, blocked?: TransferState["blocked"]) {
    const next = { added: 0, existing: 0, failed: 0, pending: 0, busy, blocked };
    for (const status of this.outcomes) next[status]++;
    this.state = next;
    this.listeners.forEach(listener => listener());
  }

  async send(api: ExportTranscriptionApi, studio: Studio, current = () => true) {
    if (this.state.busy) return;
    const indices = this.outcomes.flatMap((status, index) => status === "pending" || status === "failed" ? [index] : []);
    if (!indices.length) return this.state;
    let blocked: TransferState["blocked"];
    this.update(true);
    try {
      for (let offset = 0; offset < indices.length && current();) {
        const { drafts, selecting, submitting } = studio.getState();
        if (selecting || submitting) { blocked = "busy"; break; }
        const room = STUDIO_TRANSCRIPTION_MAX_FILES - drafts.length;
        if (room <= 0) { blocked = "full"; break; }
        const page = indices.slice(offset, offset + Math.min(room, STUDIO_TRANSCRIPTION_PATH_LIMIT));
        const files = await api.transcriptionFiles({ id: this.batch.id, indices: page });
        if (!current()) break;
        if (files.length !== page.length) { blocked = "changed"; break; }
        const valid: number[] = [], paths: string[] = [];
        files.forEach((file, i) => {
          if (file) { valid.push(page[i]); paths.push(file); }
          else this.outcomes[page[i]] = "failed";
        });
        if (paths.length) {
          const result = await studio.addMediaFiles(paths);
          if (!result || result.length !== valid.length) { blocked = "busy"; break; }
          result.forEach((status, i) => { this.outcomes[valid[i]] = status; });
          if (result.includes("pending")) { blocked = "full"; break; }
        }
        offset += page.length;
        this.update(true);
      }
    } catch { blocked = "changed"; }
    finally { this.update(false, blocked); }
    return this.state;
  }
}
