import type { GroupId } from "./groups";

export const askModes = ["off", "supervised", "full"] as const;
export type AskMode = (typeof askModes)[number];

type Cell = string | number | null;

/** What a tool returned for the question, kept short for the screen. */
export type Evidence =
  | {
      kind: "query";
      period: { from: string; to: string; partial: boolean };
      rows: Record<string, Cell>[];
      total?: Record<string, Cell>;
      /** Rows the Owner can still ask for: rows cut here plus rows the query itself cut. */
      more: number;
    }
  | { kind: "calc"; expr: string; result: number };

/** A category change waiting for the Owner's approval. Nothing is saved. */
export type Proposal = {
  payee: string;
  from: GroupId | null;
  to: GroupId;
  affectedCount: number;
};

/** A category change saved in full mode. The id undoes it. */
export type Change = { payee: string; from: GroupId | null; to: GroupId; id: string };

export type AskResult = {
  answer: string;
  evidence: Evidence[];
  proposals: Proposal[];
  changes: Change[];
};
