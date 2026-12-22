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

/** Text with account, card, NIK, phone and email masked. Only `ingest/redact.ts` makes it. */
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
