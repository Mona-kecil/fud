import type { GmailStatus } from "../../domain/gmail";
import type { PayeeData, OwnerRecord } from "./record-types";

export type Loaded<T> =
  { kind: "ready"; data: T } | { kind: "unavailable"; reason: "auth" | "server" | "transport" };

export type Bootstrap =
  | { kind: "signed-out" }
  | { kind: "demo"; now: number; url: string }
  | {
      kind: "owner";
      owner: string;
      now: number;

      url: string;
      recordPath: string;
      record: Loaded<OwnerRecord>;
      gmail: GmailStatus | null;
      payee: { name: string; data: PayeeData | null } | null;
    };
