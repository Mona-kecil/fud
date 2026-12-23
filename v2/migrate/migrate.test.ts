import { Effect } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { makeStore, keyOf, rowId, type CommitError } from "../core/commit.ts";
import { totalsByMonth } from "../core/flow.ts";
import type { Change, ChangeEntry } from "../core/model.ts";
import { CurrentOwner } from "../core/services.ts";
import { overlapMs, planRun } from "../ingest/sync.ts";
import { makeD1 } from "../store/d1/adapter.ts";
import { makeD1Mailboxes } from "../store/d1/mailboxes.ts";
import { checkMigration, type Difference } from "./check.ts";
import { planDump } from "./plan.ts";
import { bindingQuery, readRaw } from "./read.ts";
import { ALICE, ASOF, BOB, openWorlds, payment, type Worlds } from "./testing.ts";
import { decodeDump, type V1Dump } from "./v1.ts";
import { world } from "./world.ts";
import { snapshot, writePlans } from "./write.ts";

let worlds: Worlds;
let dump: V1Dump;

const readV1 = async () =>
  decodeDump(await readRaw(bindingQuery(worlds.v1), { tokens: true, asOf: ASOF }));

const migrate = (from = dump, options?: { chunkBytes?: number }) =>
  writePlans(worlds.v2, planDump(from), options);

const check = (from = dump) => checkMigration(from, worlds.v2);

const run = <A, E>(owner: string, effect: Effect.Effect<A, E, CurrentOwner>) =>
  Effect.runPromise(effect.pipe(Effect.provideService(CurrentOwner, { id: owner })));

const store = () => makeStore(makeD1(worlds.v2));
const log = async (owner = ALICE) =>
  [...(await run(owner, store().changes({ limit: 500 }))).items].reverse();
const transactions = async (owner = ALICE) =>
  (await run(owner, store().transactions({ includeDeleted: true, limit: 500 }))).items;

const sql = (statement: string, ...binds: unknown[]) =>
  worlds.v2
    .prepare(statement)
    .bind(...binds)
    .run();

const summary = (differences: ReadonlyArray<Difference>) =>
  differences.map(({ rule, owner, month, count }) => ({ rule, owner, month, count }));

beforeAll(async () => {
  worlds = await openWorlds();
  await worlds.seed(world);
  dump = await readV1();
});
afterAll(() => worlds.dispose());
beforeEach(() => worlds.clearV2());

describe("write and check", () => {
  test("the whole record migrates with no difference", async () => {
    expect(await migrate()).toEqual({ written: 2, refused: [] });
    expect(await check()).toEqual([]);
  });

  test("a second run changes nothing", async () => {
    await migrate();
    const first = await snapshot(worlds.v2);
    expect(first["transactions"]!.length).toBeGreaterThan(10);
    await migrate();
    expect(await snapshot(worlds.v2)).toEqual(first);
  });

  test("V2 reads a carried connection and starts where V1 stopped", async () => {
    await migrate();
    const mailbox = (await run(BOB, makeD1Mailboxes(worlds.v2).find()))!;
    expect(mailbox).toMatchObject({ run: null, current: null, lastError: "temporary" });
    const { senders } = await run(BOB, store().settings());
    expect(mailbox.readSenders).toEqual(senders);
    expect(planRun(mailbox, senders, ASOF + 60_000).from).toBe(mailbox.syncedThrough - overlapMs);
  });

  test("small chunks write the same rows", async () => {
    await migrate();
    const whole = await snapshot(worlds.v2);
    await worlds.clearV2();
    await migrate(dump, { chunkBytes: 300 });
    expect(await snapshot(worlds.v2)).toEqual(whole);
  });

  test("midnight in Jakarta splits the months", async () => {
    await migrate();
    const rows = await transactions();
    const only = rows.filter(({ id }) => id === "june-end" || id === "july-start");
    const lookup = { categories: new Map(), payeeCategories: new Map() };
    const months = totalsByMonth(only, lookup, "WIB");
    expect([...months].map(([month, sum]) => [month, sum.uncategorized.out]).sort()).toEqual([
      ["2026-06", 111_100],
      ["2026-07", 222_200],
    ]);
  });
});

describe("the check fails when V2 differs", () => {
  const one = `WHERE ownerId = '${ALICE}' AND id = 'july-start'`;

  test.each([
    ["an amount", `UPDATE transactions SET amount = amount + 100 ${one}`, "transaction.amount"],
    ["a currency", `UPDATE transactions SET currency = 'SGD' ${one}`, "transaction.amount"],
    ["a direction", `UPDATE transactions SET direction = 'in' ${one}`, "transaction.direction"],
    ["a date", `UPDATE transactions SET occurredAt = occurredAt + 1 ${one}`, "transaction.date"],
    ["a delete", `UPDATE transactions SET deletedAt = 5 ${one}`, "transaction.deletion"],
    [
      "a category",
      `UPDATE transactions SET categoryOverrideId = 'travel' ${one}`,
      "transaction.category",
    ],
    ["a missing transaction", `DELETE FROM transactions ${one}`, "transaction.missing"],
    [
      "a missing source",
      `DELETE FROM sources WHERE ownerId = '${ALICE}' AND id = 'junk'`,
      "source.missing",
    ],
    [
      "a source's mail facts",
      `UPDATE sources SET source = json_set(source, '$.subject', 'Lain') WHERE id = 'junk'`,
      "source.row",
    ],
    [
      "an extraction amount",
      `UPDATE sources SET extraction = json_set(extraction, '$.items[0].amountText', 'IDR 1,00')
       WHERE ownerId = '${ALICE}' AND id = 'e-salary'`,
      "source.extraction",
    ],
    [
      "a Payee's category",
      `UPDATE payees SET categoryId = 'travel' WHERE ownerId = '${BOB}'`,
      "payee.category",
    ],
    ["a category's kind", "UPDATE categories SET kind = 'income' WHERE id = 'own'", "category.row"],
    ["a dismissal", "UPDATE dismissals SET endedAt = endedAt + 1", "dismissal"],
    ["the Alert amount", "UPDATE settings SET transferCheckMinIdr = 1", "settings"],
    ["an emptied sender list", "UPDATE settings SET senders = '[]'", "settings.senders"],
    [
      "one sender too many",
      `UPDATE settings SET senders = json_insert(senders, '$[#]',
         json('{"kind":"domain","domain":"stranger.example.test"}'))`,
      "settings.senders",
    ],
    ["an invented Owner name", `UPDATE settings SET ownerNames = '["Nara"]'`, "settings"],
    [
      "a lost change",
      `DELETE FROM changeEntries WHERE ownerId = '${ALICE}' AND entity = 'transaction'`,
      "history.deletion",
    ],
    ["a grant", "UPDATE mcpGrants SET access = 'write' WHERE access = 'read'", "grant"],
    ["a Gmail cursor", "UPDATE gmailConnections SET syncedThrough = 9", "gmail.connection"],
    ["a V1 run left behind", "UPDATE gmailConnections SET runId = 'v1'", "gmail.connection"],
    ["a look back due at once", "UPDATE gmailConnections SET lookedBackAt = 0", "gmail.connection"],
    ["a sender not read", "UPDATE gmailConnections SET readSenders = '[]'", "gmail.readSenders"],
    [
      "an error V2 cannot read",
      "UPDATE gmailConnections SET lastError = 'format'",
      "gmail.unreadable",
    ],
    ["an analytics choice", "UPDATE ownerAnalytics SET enabled = 1", "analytics"],
    ["a row that does not decode", `UPDATE transactions SET status = 'odd' ${one}`, "v2.read"],
  ])("%s", async (_name, statement, rule) => {
    await migrate();
    await sql(statement);
    expect((await check()).map((difference) => difference.rule)).toContain(rule);
  });

  test("a money difference names the Owner's number and the month", async () => {
    await migrate();
    await sql(`UPDATE transactions SET amount = amount + 100 ${one}`);
    expect(summary(await check())).toEqual(
      expect.arrayContaining([
        { rule: "money.month", owner: 1, month: "2026-07", count: 1 },
        { rule: "money.daily", owner: 1, month: "2026-07", count: 1 },
      ]),
    );
  });

  test("V1 totals that drifted from its own rows show", async () => {
    await migrate();
    const drifted = {
      ...dump,
      tables: {
        ...dump.tables,
        ownerDailySpending: dump.tables.ownerDailySpending.map((row) => ({
          ...row,
          spentMinor: row.spentMinor + 1,
        })),
      },
    };
    expect(new Set((await check(drifted)).map(({ rule }) => rule))).toEqual(new Set(["money.daily"]));
  });
});

/** The stored value of the row a change entry names. */
async function rowNow(entry: ChangeEntry) {
  const id = rowId(entry.entity, keyOf(entry.entity, entry.after));
  if (entry.entity === "settings") return run(ALICE, store().settings());
  const rows =
    entry.entity === "payee"
      ? (await run(ALICE, store().payees({ limit: 500 }))).items
      : await transactions();
  return (
    rows.find((row) => rowId(entry.entity, keyOf(entry.entity, row)) === id) ?? {
      ...entry.after,
      categoryId: null,
      suggestedCategoryId: null,
    }
  );
}

describe("undo of migrated history", () => {
  const attempt = (change: Change) =>
    run(
      ALICE,
      store()
        .undo({ kind: "owner" }, change.id)
        .pipe(
          Effect.as("undone"),
          Effect.catch((error: CommitError) => Effect.succeed(error._tag)),
        ),
    );

  test("each change restores what it names or refuses with Conflict", async () => {
    await migrate();
    const changes = await log();
    expect(changes.length).toBeGreaterThan(5);
    const outcomes: string[] = [];
    for (const change of changes) {
      await worlds.clearV2();
      await migrate();
      const outcome = await attempt(change);
      outcomes.push(outcome);
      const later = changes.filter((other) => other.id > change.id);
      const touched = change.entries.some((entry) =>
        later.some((other) =>
          other.entries.some(
            (next) =>
              next.entity === entry.entity &&
              String(keyOf(next.entity, next.after)) === String(keyOf(entry.entity, entry.after)),
          ),
        ),
      );
      expect(outcome).toBe(touched ? "Conflict" : "undone");
      if (outcome === "undone")
        for (const entry of change.entries) expect(await rowNow(entry)).toEqual(entry.before);
    }
    expect(new Set(outcomes)).toEqual(new Set(["undone", "Conflict"]));
  });

  test("the last change brings a Payee moved outside a batch up to date", async () => {
    await migrate();
    const last = (await log()).at(-1)!;
    expect(last.actor).toEqual({ kind: "system", job: "migration" });
    expect(last.entries.map((entry) => keyOf(entry.entity, entry.after))).toEqual([
      ["WARUNG REKAAN"],
    ]);
  });
});

describe("reruns", () => {
  const edit = (owner: string) =>
    run(
      owner,
      store().commit({ kind: "owner" }, [
        { op: "set", entity: "transaction", id: "warung", set: { note: "Dari V2" } },
      ]),
    );

  test("an Owner changed in V2 is left alone while others are written", async () => {
    await migrate();
    await edit(ALICE);
    const before = await snapshot(worlds.v2);
    expect(await migrate()).toEqual({ written: 1, refused: [ALICE] });
    expect(await snapshot(worlds.v2)).toEqual(before);
  });

  test("an Owner who started in V2 is left alone", async () => {
    await run(
      BOB,
      store().commit({ kind: "owner" }, [
        { op: "set", entity: "settings", set: { zone: "WIT" } },
      ]),
    );
    expect((await migrate()).refused).toEqual([BOB]);
    expect(await transactions(BOB)).toEqual([]);
  });

  test("a V1 error V2 does not know is carried as temporary", async () => {
    const odd = {
      ...dump,
      tables: {
        ...dump.tables,
        gmailConnections: dump.tables.gmailConnections.map((row) => ({
          ...row,
          lastError: "format",
        })),
      },
    };
    await migrate(odd);
    expect(await run(BOB, makeD1Mailboxes(worlds.v2).find())).toMatchObject({
      lastError: "temporary",
    });
    expect(await check(odd)).toEqual([]);
  });

  /** V2's first write to a mailbox is a job taking it. */
  const ran = async (owner: string) => {
    const mailboxes = makeD1Mailboxes(worlds.v2);
    const { connectionId } = (await run(owner, mailboxes.find()))!;
    const claim = (await run(owner, mailboxes.claim(connectionId)))!;
    await run(owner, mailboxes.renewTokens(claim.lease, "renewed by V2"));
    return mailboxes;
  };

  test("an Owner whose mailbox V2 ran is left alone", async () => {
    await migrate();
    const mailboxes = await ran(BOB);
    expect(await migrate()).toEqual({ written: 1, refused: [BOB] });
    expect((await run(BOB, mailboxes.find()))!.tokens).toBe("renewed by V2");
  });

  test("a mailbox disconnected in V2 does not come back", async () => {
    await migrate();
    await sql("DELETE FROM gmailConnections WHERE ownerId = ?1", BOB);
    expect((await migrate()).refused).toEqual([BOB]);
    expect(await run(BOB, makeD1Mailboxes(worlds.v2).find())).toBeNull();
  });

  test("a write that fails leaves the Owner as before, and the next run repairs it", async () => {
    await migrate();
    const before = await snapshot(worlds.v2);
    await sql("CREATE TRIGGER boom BEFORE INSERT ON payees BEGIN SELECT RAISE(ABORT, 'boom'); END");
    try {
      await expect(migrate()).rejects.toThrow(/boom/);
      expect(await snapshot(worlds.v2)).toEqual(before);
    } finally {
      await sql("DROP TRIGGER boom");
    }
    await migrate();
    expect(await snapshot(worlds.v2)).toEqual(before);
  });

  test("a later read of V1 replaces the rows", async () => {
    await migrate();
    await worlds.seed(payment("late", { amountMinor: 333_300 }));
    const next = await readV1();
    expect((await check(next)).map(({ rule }) => rule)).toContain("transaction.missing");
    await migrate(next);
    expect(await check(next)).toEqual([]);
  });

  test("an Owner gone from V1 leaves no migrated rows", async () => {
    await migrate();
    const without = {
      ...dump,
      tables: Object.fromEntries(
        Object.entries(dump.tables).map(([name, rows]) => [
          name,
          rows.filter((row) => row.userId !== BOB),
        ]),
      ) as unknown as V1Dump["tables"],
    };
    expect((await check(without)).map(({ rule }) => rule)).toContain("owner.extra");
    await migrate(without);
    expect(await check(without)).toEqual([]);
  });
});
