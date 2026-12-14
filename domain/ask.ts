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

export type ChatStep =
  | { kind: "model"; round: number }
  | { kind: "query" | "calc" | "category" | "save" }
  | { kind: "read"; from: string; to: string; rows: number };

export type ChatTurn = {
  id: number;
  question: string;
  createdAt: number;
  expiresAt: number;
  result: AskResult;
};
export type ChatSummary = {
  thread: string;
  title: string;
  titleExpiresAt: number;
  updatedAt: number;
  last: number;
};
export type ChatList = { days: 3 | 365; threads: ChatSummary[]; more: boolean };
export type ChatPage = { turns: ChatTurn[]; more: boolean };
export type ChatEvent =
  | { type: "progress"; step: ChatStep }
  | { type: "done"; thread: string | null; turn: ChatTurn }
  | { type: "error"; status: number };
