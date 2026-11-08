import type { OwnerPreferences, PreferencesInput } from "../../domain/preferences";
import type { Ledger } from "../../worker/ledger";
import type { GmailSettings, GmailStatus, GmailDisconnectResult } from "../../domain/gmail";
import type { InboundEmail } from "../../domain/model";
import type { GroupId } from "../../domain/groups";
import type { MonthData, RepeatingPaymentEnd, TrendsData } from "../../app/month";

export type PayeeData = NonNullable<Awaited<ReturnType<Ledger["payee"]>>>;
export type RecordData = {
  preferences: OwnerPreferences;
  data: MonthData;
  trends: TrendsData;
  emails: InboundEmail[];
  latestEmailAt: number | null;
  publicKey: string | null;
};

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
  alerts?: PushSettings;
  demo?: { reset: () => void };
  refresh?: () => Promise<void>;
  refreshing?: boolean;
  refreshError?: boolean;
  gmail?: {
    status: GmailStatus | null | undefined;
    connect: (settings: GmailSettings) => Promise<{ url: string }>;
    import: () => Promise<unknown>;
    disconnect: () => Promise<GmailDisconnectResult>;
  };
  now: number;
  today: string;
  month: string;
  currentMonth: string;
  data: MonthData | null | undefined;
  trends: TrendsData | null | undefined;
  emails: InboundEmail[] | null | undefined;
  latestEmailAt: number | null | undefined;
  usePayee: (name: string, today: string) => PayeeData | null | undefined;
  unseen: ReadonlySet<string>;
  markSeen: (id: string) => void;
  setPayeeGroup: (counterparty: string, group: GroupId | null) => Promise<unknown>;
  endRepeatingPayment: (payment: RepeatingPaymentEnd) => Promise<unknown>;
};
