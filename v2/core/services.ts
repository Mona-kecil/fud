import { Context, Schema, type Brand, type Effect } from "effect";
import type { CommitError, Edit, Guard, Port, StoreError } from "./commit.ts";
import type {
  Account,
  Actor,
  Category,
  Change,
  ChangeId,
  Dismissal,
  Extraction,
  LocalDate,
  Payee,
  Settings,
  SourceRecord,
  TaxYear,
  Transaction,
  YearEndBalance,
} from "./model.ts";

export type Owner = { readonly id: string };

export class CurrentOwner extends Context.Service<CurrentOwner, Owner>()("fud/CurrentOwner") {}

export type Page<Item, Cursor> = {
  readonly items: ReadonlyArray<Item>;
  readonly next: Cursor | null;
};

export type PageQuery<Cursor> = { readonly after?: Cursor; readonly limit?: number };

export const pageSize = (limit = 100) => Math.min(Math.max(Math.trunc(limit), 1), 500);

export type TxCursor = Pick<Transaction, "occurredAt" | "id">;

export type TxQuery = PageQuery<TxCursor> & {
  readonly from?: number;
  readonly before?: number;
  readonly payeeKey?: string;
  readonly status?: Transaction["status"];
  readonly includeDeleted?: boolean;
};

export type PayeeQuery = PageQuery<string>;

export type ChangeQuery = PageQuery<ChangeId>;

export type Read<A> = Effect.Effect<A, StoreError, CurrentOwner>;

/** What a plan stands on. The head and the rows come from one snapshot. */
export type Basis = {
  /** The Owner's latest change number, 0 before the first. */
  readonly head: number;
  readonly settings: Settings;
  readonly categories: ReadonlyArray<Category>;
  readonly accounts: ReadonlyArray<Account>;
  readonly taxYears: ReadonlyArray<TaxYear>;
};

export type NearbyQuery = {
  readonly windows: ReadonlyArray<{ readonly from: number; readonly before: number }>;
  readonly payeeKeys: ReadonlyArray<string>;
};

export type Nearby = {
  /** Transactions that occurred inside a window. A deleted one still answers for its mail. */
  readonly rows: ReadonlyArray<Transaction>;
  /** The stored payees among the keys. */
  readonly payees: ReadonlyArray<Payee>;
};

export type Reads = {
  readonly transactions: (query: TxQuery) => Read<Page<Transaction, TxCursor>>;
  readonly payees: (query: PayeeQuery) => Read<Page<Payee, string>>;
  readonly changes: (query: ChangeQuery) => Read<Page<Change, ChangeId>>;
  readonly categories: () => Read<ReadonlyArray<Category>>;
  readonly accounts: () => Read<ReadonlyArray<Account>>;
  readonly balances: () => Read<ReadonlyArray<YearEndBalance>>;
  readonly dismissals: () => Read<ReadonlyArray<Dismissal>>;
  readonly settings: () => Read<Settings>;
  readonly taxYears: () => Read<ReadonlyArray<TaxYear>>;
  readonly source: (id: string) => Read<SourceRecord | null>;
  readonly sourcesById: (ids: ReadonlyArray<string>) => Read<ReadonlyArray<SourceRecord>>;
  // Each of the next two is one D1 statement: a Worker invocation gets 50.
  readonly basis: () => Read<Basis>;
  readonly nearby: (query: NearbyQuery) => Read<Nearby>;
};

export type Adapter = Reads & Port;

export type Writes = {
  readonly commit: (
    actor: Actor,
    edits: ReadonlyArray<Edit>,
    guard?: Guard,
  ) => Effect.Effect<ChangeId | null, CommitError, CurrentOwner>;
  readonly undo: (
    actor: Actor,
    change: ChangeId,
  ) => Effect.Effect<ChangeId | null, CommitError, CurrentOwner>;
};

export class Store extends Context.Service<Store, Reads & Writes>()("fud/Store") {}

/** Text `ingest/redact.ts` has been over: no address, and no long number a field did not cite. */
export type Redacted = string & Brand.Brand<"Redacted">;

export type ExtractInput = {
  readonly from: Redacted;
  readonly subject: Redacted;
  readonly receivedAt: number;
  readonly text: Redacted;
  /** The categories the model may pick. */
  readonly categories: ReadonlyArray<{ readonly id: string; readonly label: Redacted }>;
};

/** This input cannot be read. Asking again gets the same answer. */
export class AiUnreadable extends Schema.TaggedError<AiUnreadable>()("AiUnreadable", {
  reason: Schema.Literals(["noBody", "refused", "cutShort", "unparseable", "badInput"]),
}) {}

/** The service failed, not the input. Ask again later. */
export class AiUnavailable extends Schema.TaggedError<AiUnavailable>()("AiUnavailable", {
  reason: Schema.Literals(["network", "timeout", "http", "badResponse"]),
  httpStatus: Schema.NullOr(Schema.Int),
  /** Google's status word, such as RESOURCE_EXHAUSTED. Its message can echo input. */
  googleStatus: Schema.NullOr(Schema.String),
}) {}

export type AiError = AiUnreadable | AiUnavailable;

export class Ai extends Context.Service<
  Ai,
  { readonly extract: (input: ExtractInput) => Effect.Effect<Extraction, AiError> }
>()("fud/Ai") {}

/** Rupiah for one whole unit of a currency, and the day the market quoted it. */
export type Rate = { readonly rate: string; readonly date: LocalDate };

export class FxUnavailable extends Schema.TaggedError<FxUnavailable>()("FxUnavailable", {
  /** `unserved`: the service said this week that it does not quote the currency. */
  reason: Schema.Literals(["network", "timeout", "http", "badResponse", "unserved"]),
  httpStatus: Schema.NullOr(Schema.Int),
}) {}

export class Fx extends Context.Service<
  Fx,
  { readonly rate: (currency: string, date: LocalDate) => Effect.Effect<Rate, FxUnavailable> }
>()("fud/Fx") {}

/** Rates by currency and asked date. They are public, so no Owner. */
export type RateCache = {
  readonly get: (currency: string, date: LocalDate) => Effect.Effect<Rate | null, StoreError>;
  readonly put: (currency: string, date: LocalDate, rate: Rate) => Effect.Effect<void, StoreError>;
  /** When the service last said it does not quote the currency. */
  readonly unservedAt: (currency: string) => Effect.Effect<number | null, StoreError>;
  readonly markUnserved: (currency: string, at: number) => Effect.Effect<void, StoreError>;
};

// --- Gmail. `ingest/gmail.ts` implements it. No error carries a token, an address, a subject
// or a body.

/** Google refused the refresh token or the scope. The Owner signs in again. */
export class GmailReconnect extends Schema.TaggedError<GmailReconnect>()("GmailReconnect", {}) {}

/** Google dropped the access token. The refresh token may still be good, so ask for a new one. */
export class GmailTokenRefused extends Schema.TaggedError<GmailTokenRefused>()(
  "GmailTokenRefused",
  {},
) {}

/** The page token belongs to no search Gmail still holds. */
export class GmailPageExpired extends Schema.TaggedError<GmailPageExpired>()(
  "GmailPageExpired",
  {},
) {}

export class MailGone extends Schema.TaggedError<MailGone>()("MailGone", {}) {}

/** Ask again later. `tokens` means the stored tokens would not open with this key. */
export class GmailUnavailable extends Schema.TaggedError<GmailUnavailable>()("GmailUnavailable", {
  reason: Schema.Literals(["network", "timeout", "http", "badResponse", "tokens"]),
  httpStatus: Schema.NullOr(Schema.Int),
}) {}

export type MailHeaders = {
  readonly receivedAt: number;
  /** Gmail's estimate of the whole message, attachments too. */
  readonly size: number;
  readonly labels: ReadonlyArray<string>;
  /** As the message holds them, first first. Names are in lower case. */
  readonly headers: ReadonlyArray<{ readonly name: string; readonly value: string }>;
};

export type MailBody = { readonly html?: string; readonly text?: string };

/** `sealed` holds new tokens to keep, or null when the old ones stand. */
export type GmailAccess = { readonly token: string; readonly sealed: string | null };

export class Gmail extends Context.Service<
  Gmail,
  {
    /** `stale` is an access token Gmail refused: a new one is asked even before it expires. */
    readonly authorize: (
      sealed: string,
      connectionId: string,
      stale?: string,
    ) => Effect.Effect<GmailAccess, GmailReconnect | GmailUnavailable, CurrentOwner>;
    readonly list: (
      token: string,
      query: string,
      pageToken: string | null,
    ) => Effect.Effect<
      { readonly ids: ReadonlyArray<string>; readonly next: string | null },
      GmailReconnect | GmailTokenRefused | GmailPageExpired | GmailUnavailable
    >;
    readonly headers: (
      token: string,
      id: string,
    ) => Effect.Effect<MailHeaders, GmailReconnect | GmailTokenRefused | MailGone | GmailUnavailable>;
    /** Both fields are missing when the message holds no text that can be read. */
    readonly body: (
      token: string,
      id: string,
    ) => Effect.Effect<MailBody, GmailReconnect | GmailTokenRefused | MailGone | GmailUnavailable>;
  }
>()("fud/Gmail") {}
