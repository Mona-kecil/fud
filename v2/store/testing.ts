import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { makeStore, type Edit, type Guard } from "../core/commit.ts";
import { category, minor, row } from "../core/fixtures.ts";
import type { MailboxesShape } from "../core/mailboxes.ts";
import {
  ChangeId,
  type Account,
  type Actor,
  type SeriesKey,
  type SourceRecord,
  type TimeZone,
  type Transaction,
} from "../core/model.ts";
import { CurrentOwner, type Adapter, type RateCache, type TxQuery } from "../core/services.ts";
import type { Connection } from "./memory-mailboxes.ts";

export type Harness = {
  readonly adapter: Adapter;
  readonly rates: RateCache;
  readonly connectGmail: (owner: string, id: string) => void | Promise<void>;
  readonly disconnectGmail: (owner: string) => void | Promise<void>;
  readonly grant: (owner: string, consentId: string, access: "read" | "write") => void | Promise<void>;
  readonly revoke: (owner: string, consentId: string) => void | Promise<void>;
};

/** A `Harness` that can also run a mailbox. */
export type MailHarness = Harness & {
  readonly mailboxes: MailboxesShape;
  readonly connectMailbox: (owner: string, connection: Connection) => void | Promise<void>;
};

export const owner: Actor = { kind: "owner" };
export const agent = (consentId: string): Actor => ({ kind: "agent", consentId });

export const run = <A, E>(
  ownerId: string,
  effect: Effect.Effect<A, E, CurrentOwner>,
  now = 1_000,
): Promise<A> =>
  Effect.runPromise(
    TestClock.setTime(now).pipe(
      Effect.andThen(effect),
      Effect.provideService(CurrentOwner, { id: ownerId }),
      Effect.provide(TestClock.layer()),
    ),
  );

export const gmail = (id: string, messageId = id, mailbox = "me@example.test"): SourceRecord => ({
  id,
  source: {
    kind: "gmail",
    mailbox,
    messageId,
    from: "alerts@bank.example.test",
    subject: "Receipt",
    receivedAt: 0,
  },
  extraction: null,
  createdAt: 0,
});

export const account = (id: string): Account => ({
  id,
  institutionText: "Fiction Bank",
  last4: null,
  label: id,
  archivedAt: null,
});

export const series: SeriesKey = {
  payeeKey: "SHOP",
  currency: "IDR",
  direction: "out",
  amount: minor(100),
};

export const addSource = (value: SourceRecord): Edit => ({
  op: "create",
  entity: "source",
  row: value,
});
export const addTx = (over: Partial<Transaction>): Edit => ({
  op: "create",
  entity: "transaction",
  row: row(over),
});
export const addCategory = (id: string): Edit => ({
  op: "create",
  entity: "category",
  row: category(id, "spending"),
});
export const addAccount = (id: string): Edit => ({
  op: "create",
  entity: "account",
  row: account(id),
});
export const setTx = (
  id: string,
  set: Extract<Edit, { op: "set"; entity: "transaction" }>["set"],
): Edit => ({ op: "set", entity: "transaction", id, set });
export const lock = (year: number, lockedAt: number | null = 5): Edit => ({
  op: "set",
  entity: "taxYear",
  year,
  set: { lockedAt },
});
export const setZone = (zone: TimeZone): Edit => ({ op: "set", entity: "settings", set: { zone } });

export const client = (adapter: Adapter, ownerId = "alice") => {
  const store = makeStore(adapter);
  const go = <A, E>(effect: Effect.Effect<A, E, CurrentOwner>, now?: number) =>
    run(ownerId, effect, now);
  const commit = (edits: ReadonlyArray<Edit>, actor: Actor = owner, guard?: Guard) =>
    go(store.commit(actor, edits, guard));
  return {
    store,
    go,
    commit,
    rejected: (edits: ReadonlyArray<Edit>, actor: Actor = owner, guard?: Guard) =>
      go(Effect.flip(store.commit(actor, edits, guard))),
    undo: (change: number, actor: Actor = owner) => go(store.undo(actor, ChangeId.make(change))),
    undoRejected: (change: number, actor: Actor = owner) =>
      go(Effect.flip(store.undo(actor, ChangeId.make(change)))),
    transactions: async (query: TxQuery = {}) =>
      (await go(store.transactions({ includeDeleted: true, ...query }))).items,
    transaction: async (id: string) =>
      (await go(store.transactions({ includeDeleted: true, limit: 500 }))).items.find(
        (entry) => entry.id === id,
      ),
    log: async () => (await go(store.changes({ limit: 500 }))).items,
  };
};
