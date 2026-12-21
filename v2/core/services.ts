import { Context, type Effect } from "effect";
import type { CommitError, Edit, Guard, Port, StoreError } from "./commit.ts";
import type {
  Account,
  Actor,
  Category,
  Change,
  ChangeId,
  Dismissal,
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
