import { gen, property, registerProfile, type Gen } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { Effect, Result } from "effect";
import { afterAll, beforeAll, expect } from "vitest";
import { taxYear } from "../core/calendar.ts";
import { defaultSettings, keyOf, rowId, type CommitError, type Edit } from "../core/commit.ts";
import { minor } from "../core/fixtures.ts";
import {
  ChangeId,
  type Actor,
  type Change,
  type Entity,
  type LocalDate,
  type Row,
} from "../core/model.ts";
import {
  account,
  addAccount,
  addCategory,
  addSource,
  addTx,
  agent,
  client,
  gmail,
  lock,
  owner,
  type Harness,
} from "./testing.ts";
import { openD1 } from "./d1/harness.ts";
import { makeMemory } from "./memory.ts";

let d1: Awaited<ReturnType<typeof openD1>>;
beforeAll(async () => {
  d1 = await openD1();
});
afterAll(() => d1.dispose());

// Each case on D1 makes real round trips, so the default 30 s budget is too tight.
registerProfile("d1", { totalGenerationTimeoutMs: null }, "pr");

// Either side of New Year in WIB, WITA and WIT.
const times = [
  Date.UTC(2026, 5, 1),
  Date.UTC(2026, 11, 31, 14, 30),
  Date.UTC(2026, 11, 31, 15, 30),
  Date.UTC(2026, 11, 31, 16, 30),
  Date.UTC(2026, 11, 31, 17, 30),
  Date.UTC(2027, 5, 1),
];
const transactionIds = ["t0", "t1", "t2", "t3"];
const sourceIds = ["s0", "s1", "s2"];

const time = gen.constantFrom(...times);
const transactionId = gen.constantFrom(...transactionIds);
const categoryId = gen.constantFrom("c0", "c0", "c1", "c2");
const accountId = gen.constantFrom("a0", "a0", "a1");
const year = gen.constantFrom(2026, 2027);
const maybe = gen.constantFrom(null, null, 1, 2);

const setTransaction = (
  set: Gen<Extract<Edit, { op: "set"; entity: "transaction" }>["set"]>,
): Gen<Edit> =>
  gen.record({ id: transactionId, set }).map(({ id, set }) => ({
    op: "set",
    entity: "transaction",
    id,
    set,
  }));

const edit: Gen<Edit> = gen.oneOf(
  gen
    .record({
      id: gen.constantFrom(...sourceIds),
      message: gen.constantFrom(null, "s0", "s1", "s2"),
    })
    .map(({ id, message }) =>
      addSource(
        message === null
          ? {
              id,
              source: { kind: "manual", actor: owner },
              extraction: null,
              createdAt: 0,
            }
          : gmail(id, message),
      ),
    ),
  gen
    .record({
      id: transactionId,
      sourceId: gen.constantFrom("s0", "s0", "s1", "s2"),
      reference: gen.constantFrom(null, null, "r0", "r1"),
      occurredAt: time,
      pending: gen.constantFrom(false, false, true),
      accountId: gen.option(accountId),
      categoryOverrideId: gen.option(categoryId),
      deletedAt: maybe,
    })
    .map(({ pending, ...fields }) =>
      addTx({
        ...fields,
        status: pending ? "pending" : "posted",
        pendingReason: pending ? "fx" : null,
      }),
    ),
  categoryId.map(addCategory),
  accountId.map(addAccount),
  setTransaction(gen.record({ note: gen.constantFrom(null, "a", "b") })),
  setTransaction(gen.record({ occurredAt: time })),
  setTransaction(gen.record({ deletedAt: maybe })),
  setTransaction(
    gen.constantFrom(
      { status: "pending" as const, pendingReason: "draft" as const },
      { status: "posted" as const, pendingReason: null },
    ),
  ),
  setTransaction(gen.record({ accountId: gen.option(accountId) })),
  setTransaction(gen.record({ categoryOverrideId: gen.option(categoryId) })),
  setTransaction(
    gen.record({ bankTransfer: gen.bool(), payeeKey: gen.constantFrom("P", "Q") }),
  ),
  setTransaction(
    gen.int({ min: 1, max: 3 }).map((amount) => ({
      money: { amount: minor(amount), currency: "USD" },
      idr: {
        amount: minor(amount * 10),
        rate: "10",
        rateDate: "2026-01-01" as LocalDate,
        rateSource: "owner" as const,
      },
    })),
  ),
  gen.record({ id: categoryId, label: gen.constantFrom("x", "y"), archivedAt: maybe }).map(
    ({ id, ...set }): Edit => ({ op: "set", entity: "category", id, set }),
  ),
  gen.record({ id: accountId, label: gen.constantFrom("x", "y"), archivedAt: maybe }).map(
    ({ id, ...set }): Edit => ({ op: "set", entity: "account", id, set }),
  ),
  gen
    .record({
      key: gen.constantFrom("SHOP", "P"),
      categoryId: gen.option(categoryId),
      suggestedCategoryId: gen.option(categoryId),
    })
    .map(({ key, ...set }): Edit => ({ op: "set", entity: "payee", key, set })),
  gen.record({ accountId, year, amount: gen.option(gen.int({ min: 1, max: 3 })) }).map(
    ({ amount, ...balance }): Edit => ({
      op: "set",
      entity: "balance",
      ...balance,
      set: { amount: amount === null ? null : minor(amount) },
    }),
  ),
  gen.record({ amount: gen.constantFrom(100, 200), endedAt: maybe }).map(
    ({ amount, endedAt }): Edit => ({
      op: "set",
      entity: "dismissal",
      series: { payeeKey: "SHOP", currency: "IDR", direction: "out", amount: minor(amount) },
      set: { endedAt },
    }),
  ),
  gen
    .record({ year, lockedAt: gen.constantFrom(null, 1, 2) })
    .map(({ year, lockedAt }): Edit => ({ op: "set", entity: "taxYear", year, set: { lockedAt } })),
  gen
    .record({ year, lockedAt: gen.constantFrom(1, 2) })
    .map(({ year, lockedAt }): Edit => ({ op: "set", entity: "taxYear", year, set: { lockedAt } })),
  gen
    .constantFrom("WIB" as const, "WITA" as const, "WIT" as const)
    .map((zone): Edit => ({ op: "set", entity: "settings", set: { zone } })),
);

const edits = gen.array(edit, { minLength: 1, maxLength: 4 });
const actorKind = gen.constantFrom("owner", "owner", "owner", "agent", "job");

const operation = gen.oneOf(
  gen.record({ kind: gen.constantFrom("commit" as const), edits, as: actorKind }),
  gen.record({ kind: gen.constantFrom("commit" as const), edits, as: actorKind }),
  gen.record({ kind: gen.constantFrom("commit" as const), edits, as: actorKind }),
  gen.record({
    kind: gen.constantFrom("undo" as const),
    back: gen.constantFrom(0, 0, 0, 1, 2),
    as: actorKind,
  }),
  gen.record({ kind: gen.constantFrom("grant" as const), live: gen.bool() }),
  // Locks land often only when nothing else in the commit can fail.
  gen.record({
    kind: gen.constantFrom("commit" as const),
    edits: gen.constantFrom([lock(2026)], [lock(2027)], [lock(2026), lock(2027)]),
    as: gen.constantFrom("owner"),
  }),
);
const operations = gen.array(operation, { maxLength: 10 });

type Operation = typeof operation extends Gen<infer Item> ? Item : never;

const base: ReadonlyArray<Edit> = [
  addCategory("c0"),
  addCategory("c1"),
  addAccount("a0"),
  addSource(gmail("s0")),
  addTx({ id: "t0", sourceId: "s0", occurredAt: times[0]!, accountId: "a0", reference: "r0" }),
  addTx({ id: "t1", sourceId: "s0", itemIndex: 1, occurredAt: times[2]! }),
  { op: "set", entity: "balance", accountId: account("a0").id, year: 2026, set: { amount: minor(5) } },
];

type Outcome = { ok: number | null } | { failed: CommitError };

async function session(harness: Harness, ownerId: string) {
  const user = client(harness.adapter, ownerId);
  await harness.grant(ownerId, "c", "write");
  await harness.connectGmail(ownerId, `g-${ownerId}`);
  await user.commit(base);
  let head = 1;
  let clock = 1_000;

  const perform = async (op: Operation): Promise<Outcome> => {
    if (op.kind === "grant") {
      if (op.live) await harness.grant(ownerId, "c", "write");
      else await harness.revoke(ownerId, "c");
      return { ok: null };
    }
    const actor: Actor =
      op.as === "agent" ? agent("c") : op.as === "job" ? { kind: "system", job: "test" } : owner;
    const write =
      op.kind === "commit"
        ? user.store.commit(
            actor,
            op.edits,
            op.as === "job" ? { gmailConnectionId: `g-${ownerId}` } : undefined,
          )
        : user.store.undo(actor, ChangeId.make(head - op.back));
    const result = await user.go(Effect.result(write), ++clock);
    if (Result.isFailure(result)) return { failed: result.failure };
    if (result.success !== null) head = result.success;
    return { ok: result.success };
  };

  const everyPage = async <Item, Cursor>(
    read: (after: Cursor | undefined) => Promise<{
      items: ReadonlyArray<Item>;
      next: Cursor | null;
    }>,
  ) => {
    const items: Item[] = [];
    let after: Cursor | undefined;
    do {
      const page = await read(after);
      items.push(...page.items);
      after = page.next ?? undefined;
    } while (after !== undefined);
    return items;
  };
  const cursor = <Cursor>(after: Cursor | undefined) => (after === undefined ? {} : { after });

  const state = async () => ({
    transactions: await everyPage((after: { occurredAt: number; id: string } | undefined) =>
      user.go(user.store.transactions({ includeDeleted: true, limit: 3, ...cursor(after) })),
    ),
    sources: (await Promise.all(sourceIds.map((id) => user.go(user.store.source(id))))).filter(
      (source) => source !== null,
    ),
    categories: await user.go(user.store.categories()),
    accounts: await user.go(user.store.accounts()),
    payees: await everyPage((after: string | undefined) =>
      user.go(user.store.payees({ limit: 1, ...cursor(after) })),
    ),
    balances: await user.go(user.store.balances()),
    dismissals: await user.go(user.store.dismissals()),
    taxYears: await user.go(user.store.taxYears()),
    settings: await user.go(user.store.settings()),
  });

  const log = () =>
    everyPage((after: ChangeId | undefined) =>
      user.go(user.store.changes({ limit: 3, ...cursor(after) })),
    );

  return { perform, state, log };
}

type Session = Awaited<ReturnType<typeof session>>;
type State = Awaited<ReturnType<Session["state"]>>;

let cases = 0;
const onD1 = () => session(d1.harness, `owner-${++cases}`);
const inMemory = () => session(makeMemory(), "owner");

const label = (outcome: Outcome) =>
  "failed" in outcome ? outcome.failed._tag : outcome.ok === null ? "nothing" : "written";

propTest(
  "memory and D1 give the same outcomes and end in the same state",
  { profile: "d1", maxRuns: 30, timeout: 180_000 },
  property(operations, async (ops, cx) => {
    const memory = await inMemory();
    const sqlite = await onD1();
    for (const op of ops) {
      const expected = await memory.perform(op);
      expect(await sqlite.perform(op)).toEqual(expected);
      cx.collect(`${op.kind}: ${label(expected)}`);
    }
    expect(await sqlite.state()).toEqual(await memory.state());
    expect(await sqlite.log()).toEqual(await memory.log());
  }),
);

/** Drops what undo may leave behind: tombstoned new rows, new sources and rows back at their default. */
function restorable(state: State, earlier: State) {
  const kept = <Item extends { id: string }>(
    items: ReadonlyArray<Item>,
    before: ReadonlyArray<Item>,
    gone: (item: Item) => boolean,
  ) => items.filter((item) => before.some(({ id }) => id === item.id) || !gone(item));
  return {
    transactions: kept(state.transactions, earlier.transactions, (row) => row.deletedAt !== null),
    categories: kept(state.categories, earlier.categories, (row) => row.archivedAt !== null),
    accounts: kept(state.accounts, earlier.accounts, (row) => row.archivedAt !== null),
    sources: state.sources.filter(({ id }) => earlier.sources.some((source) => source.id === id)),
    payees: state.payees.filter(
      (row) => row.categoryId !== null || row.suggestedCategoryId !== null,
    ),
    balances: state.balances.filter((row) => row.amount !== null),
    dismissals: state.dismissals.filter((row) => row.endedAt !== null),
    taxYears: state.taxYears.filter((row) => row.lockedAt !== null),
    settings: state.settings,
  };
}

propTest(
  "a commit and its undo restore every row, tombstones aside",
  { maxRuns: 300, timeout: 60_000 },
  property(operations, edits, async (ops, last, cx) => {
    const user = await inMemory();
    for (const op of ops) await user.perform(op);
    const before = await user.state();
    const committed = await user.perform({ kind: "commit", edits: last, as: "owner" });
    cx.assume("ok" in committed && committed.ok !== null);
    const undone = await user.perform({ kind: "undo", back: 0, as: "owner" });
    expect(undone).toHaveProperty("ok");
    const after = await user.state();
    expect(restorable(after, before)).toEqual(restorable(before, before));
    cx.collect(last.length > 1 ? "several edits" : "one edit");
  }),
);

function replay(log: ReadonlyArray<Change>) {
  const rows = new Map<string, { entity: Entity; row: object }>();
  for (const change of [...log].reverse())
    for (const { entity, after } of change.entries)
      rows.set(rowId(entity, keyOf(entity, after)), { entity, row: after });
  return rows;
}

const flattened = (state: State) => {
  const lists: Array<[Entity, ReadonlyArray<object>]> = [
    ["transaction", state.transactions],
    ["source", state.sources],
    ["category", state.categories],
    ["account", state.accounts],
    ["payee", state.payees],
    ["balance", state.balances],
    ["dismissal", state.dismissals],
    ["taxYear", state.taxYears],
  ];
  return new Map(
    lists.flatMap(([entity, list]) =>
      list.map((entry) => [rowId(entity, keyOf(entity, entry)), { entity, row: entry }] as const),
    ),
  );
};

propTest(
  "replaying the change log's after rows rebuilds the current state",
  { maxRuns: 300, timeout: 60_000 },
  property(operations, async (ops, cx) => {
    const user = await inMemory();
    for (const op of ops) cx.collect(`${op.kind}: ${label(await user.perform(op))}`);
    const state = await user.state();
    const rebuilt = replay(await user.log());
    const settings = rebuilt.get(rowId("settings", []));
    rebuilt.delete(rowId("settings", []));
    expect(rebuilt).toEqual(flattened(state));
    expect(settings?.row ?? defaultSettings).toEqual(state.settings);
  })
    .cover("commit: written", 40)
    .cover("commit: YearLocked", 3)
    .cover("commit: Duplicate", 5)
    .cover("commit: GuardFailed", 1)
    .cover("undo: written", 10),
);

const lockedYears = (state: State) =>
  state.taxYears.filter((row) => row.lockedAt !== null).map((row) => row.year);

const datedIn = (state: State, wanted: number) => ({
  zone: state.settings.zone,
  transactions: state.transactions
    .filter((row) => taxYear(row.occurredAt, state.settings.zone) === wanted)
    .sort((a: Row<"transaction">, b: Row<"transaction">) => a.id.localeCompare(b.id)),
  balances: state.balances.filter((row) => row.year === wanted),
});

propTest(
  "no sequence changes anything inside a locked year",
  { maxRuns: 400, timeout: 60_000 },
  property(operations, async (ops, cx) => {
    const user = await inMemory();
    let before = await user.state();
    for (const op of ops) {
      const outcome = await user.perform(op);
      const after = await user.state();
      const closed = lockedYears(before).filter((entry) => lockedYears(after).includes(entry));
      for (const entry of closed) expect(datedIn(after, entry)).toEqual(datedIn(before, entry));
      for (const entry of lockedYears(after))
        expect(
          datedIn(after, entry).transactions.filter(
            (row) => row.status === "pending" && row.deletedAt === null,
          ),
        ).toEqual([]);
      if (closed.length && label(outcome) === "written") cx.collect("wrote beside a locked year");
      if (label(outcome) === "YearLocked") cx.collect("refused by a locked year");
      before = after;
    }
  })
    .cover("wrote beside a locked year", 10)
    .cover("refused by a locked year", 8),
);
