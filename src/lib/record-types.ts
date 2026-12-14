import type { OwnerPreferences, PreferencesInput } from "../../domain/preferences";
import type { Ledger } from "../../worker/ledger";
import type { GmailSettings, GmailStatus, GmailDisconnectResult } from "../../domain/gmail";

import type * as api from "../../app/data";
import type { AskMode } from "../../domain/ask";
import type { GroupId } from "../../domain/groups";
import type { MonthData, RepeatingPaymentEnd, TrendsData } from "../../app/month";

export type PayeeData = NonNullable<Awaited<ReturnType<Ledger["payee"]>>>;
export type RecordData = {
  preferences: OwnerPreferences;
  data: MonthData;
  trends: TrendsData;
  unreadReceipts?: number;
  failedToday?: number;
  latestEmailAt: number | null;
  publicKey: string | null;
  agentAvailable?: boolean;
  askMode?: AskMode;
  merchantAvailable?: boolean;
};

export type HomeRecord = Pick<
  RecordData,
  "failedToday" | "publicKey" | "agentAvailable" | "askMode" | "merchantAvailable"
> & {
  preferences: Pick<OwnerPreferences, "onboarded">;
  revision: string;
  today: string;
  data: Pick<MonthData, "transactions" | "spentMinor" | "usualSpentMinor" | "rules"> & {
    days: { date: string; spentMinor: number; count: number }[];
    transfer: { counterparty: string; amountMinor: number } | null;
  };
};
export type OwnerRecord = HomeRecord | RecordData;

export type PushState =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "homeScreen" }
  | { kind: "unsupported" }
  | { kind: "blocked" }
  | { kind: "ready"; subscription: PushSubscription | null };

export type PushSettings = {
  publicKey: string | null | undefined;
  readState: () => Promise<PushState>;
  subscribe: (subscription: { endpoint: string; p256dh: string; auth: string }) => Promise<unknown>;
  unsubscribe: (subscription: { endpoint: string }) => Promise<unknown>;
};

export type Live = {
  preferences?: OwnerPreferences;
  setPreferences?: (input: PreferencesInput) => Promise<OwnerPreferences>;
  suggestCategory?: (name: string) => Promise<GroupId | null>;
  ask?: { mode: AskMode; send: typeof api.ask; conversations?: typeof api.conversations };
  alerts?: PushSettings;
  demo?: { reset: () => void };
  refresh?: () => Promise<void>;
  refreshing?: boolean;
  refreshError?: boolean;
  gmail?: {
    status: GmailStatus | null | undefined;
    connect: (settings: GmailSettings) => Promise<{ url: string }>;
    setReceiptAi: (revision: string, enabled: boolean) => Promise<void>;
    import: () => Promise<unknown>;
    disconnect: () => Promise<GmailDisconnectResult>;
  };
  now: number;
  today: string;
  month: string;
  currentMonth: string;
  home?: HomeRecord["data"];
  history?: MonthData["transactions"] | null;
  historyStale?: boolean;
  requestHistory?: () => void;
  data: MonthData | null | undefined;
  trends: TrendsData | null | undefined;
  unreadReceipts?: number;
  failedToday?: number;
  usePayee: (name: string, today: string) => PayeeData | null | undefined;
  unseen: ReadonlySet<string>;
  markSeen: (id: string) => void;
  setPayeeGroup: (
    counterparty: string,
    group: GroupId | null,
    onlyUnassigned?: true,
  ) => Promise<unknown>;
  undoCorrection?: (id: string) => Promise<void>;
  endRepeatingPayment: (payment: RepeatingPaymentEnd) => Promise<unknown>;
};
