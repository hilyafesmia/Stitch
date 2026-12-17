import type { Plan } from '../engine/types';

/** Review edits sent from the UI; each re-runs only the joins it touches. */
export type EditOp =
  | { type: 'setDy'; result: string; link: number; dy: number }
  | { type: 'review'; result: string; link: number }
  | { type: 'split'; result: string; link: number }
  | { type: 'move'; result: string; from: number; to: number }
  | { type: 'remove'; result: string; index: number }
  | { type: 'insert'; result: string; frames: number[]; at: number }
  | { type: 'merge'; upper: string; lower: string };

export interface IngestResult {
  plan: Plan;
  /** Scaled JPEG previews per frame id, for the review screen. */
  previews: Record<number, Blob>;
}

export interface ExportOptions {
  result: string;
  removeBars: boolean;
}

export interface Api {
  ingest(files: File[]): Promise<IngestResult>;
  edit(op: EditOp): Promise<Plan>;
  exportPng(opts: ExportOptions): Promise<Blob>;
  debugBundle(): Promise<Blob>;
}

export type Request = { id: number; method: keyof Api; args: unknown[] };
export type Response = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };
export type ProgressMessage = { type: 'progress'; stage: string; done: number; total: number };
