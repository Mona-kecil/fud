import type { GmailStatus } from "../../domain/gmail";
import type { PayeeData, RecordData } from "./record-types";

export type Loaded<T> =
  { kind: "ready"; data: T } | { kind: "unavailable"; reason: "auth" | "server" | "transport" };

export type Bootstrap =
  | { kind: "signed-out" }
  | { kind: "demo"; now: number; initialView: string | null; url: string }
  | {
      kind: "owner";
      owner: string;
      now: number;
      initialView: string | null;
      url: string;
      recordPath: string;
      record: Loaded<RecordData>;
      gmail: GmailStatus | null;
      payee: { name: string; data: PayeeData | null } | null;
    };
