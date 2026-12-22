import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { Effect } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { minor } from "../../core/fixtures.ts";
import { storeContract } from "../contract.ts";
import {
  addAccount,
  addCategory,
  addSource,
  addTx,
  client,
  gmail,
  series,
  setTx,
} from "../testing.ts";
import { makeD1 } from "./adapter.ts";
import { openD1 } from "./harness.ts";

let d1: Awaited<ReturnType<typeof openD1>>;
beforeAll(async () => {
  d1 = await openD1();
});
afterAll(() => d1.dispose());

storeContract("d1", async () => {
  await d1.clear();
  return d1.harness;
});

describe("D1 adapter", () => {
  beforeEach(() => d1.clear());

  test("runs as many statements for 500 edits as for 5", async () => {
    const sizes: number[] = [];
    let queries = 0;
    const counting = {
      prepare: (sql: string) => {
        queries++;
        return d1.db.prepare(sql);
      },
      batch: (statements: D1PreparedStatement[]) => {
        sizes.push(statements.length);
        return d1.db.batch(statements);
      },
    } as unknown as D1Database;
    const alice = client(makeD1(counting));
    await alice.commit([addSource(gmail("s")), addCategory("c")]);
    const measure = async (prefix: string, count: number) => {
      const ids = Array.from({ length: count }, (_, index) => `${prefix}${index}`);
      sizes.length = 0;
      queries = 0;
      await alice.commit(ids.map((id) => addTx({ id, reference: id, categoryOverrideId: "c" })));
      await alice.commit(ids.map((id) => setTx(id, { note: "x" })));
      return { sizes: [...sizes], queries };
    };
    expect(await measure("big", 500)).toEqual(await measure("small", 5));
  });

  test("searches an index in every statement it runs", async () => {
    const ran = new Set<string>();
    const recording = {
      prepare: (sql: string) => {
        ran.add(sql);
        return d1.db.prepare(sql);
      },
      batch: (statements: D1PreparedStatement[]) => d1.db.batch(statements),
    } as unknown as D1Database;
    const alice = client(makeD1(recording));
    await alice.commit([
      addSource(gmail("s")),
      addAccount("a"),
      addCategory("c"),
      addTx({ reference: "r", accountId: "a" }),
    ]);
    await alice.commit([
      setTx("t", { categoryOverrideId: "c" }),
      { op: "set", entity: "payee", key: "SHOP", set: { categoryId: "c" } },
      { op: "set", entity: "balance", accountId: "a", year: 2026, set: { amount: minor(1) } },
      { op: "set", entity: "dismissal", series, set: { endedAt: 1 } },
    ]);
    await alice.undo(2);
    await alice.log();
    await alice.go(alice.store.transactions({ after: { occurredAt: 1, id: "t" } }));
    await alice.go(alice.store.transactions({ payeeKey: "SHOP" }));
    await alice.go(alice.store.payees({ after: "A" }));
    await alice.go(alice.store.source("s"));
    await alice.go(alice.store.sourcesById(["s"]));
    await alice.go(alice.store.basis());
    await alice.go(
      alice.store.nearby({
        windows: [{ from: 0, before: 1 }],
        payeeKeys: ["SHOP"],
      }),
    );
    await alice.go(alice.store.transactions({ status: "pending" }));

    const scans: string[] = [];
    const searches: string[] = [];
    for (const sql of ran) {
      if (sql.startsWith("INSERT")) continue;
      const count = Math.max(0, ...[...sql.matchAll(/\?(\d+)/g)].map((match) => Number(match[1])));
      const { results } = await d1.db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...Array.from({ length: count }, () => "[]"))
        .all<{ detail: string }>();
      searches.push(...results.map(({ detail }) => detail));
      for (const { detail } of results)
        if (/^SCAN (?!json_each)/.test(detail)) scans.push(`${detail} <- ${sql}`);
    }
    expect(scans).toEqual([]);
    for (const columns of [
      "sources_message (ownerId=? AND mailbox=? AND messageId=?)",
      "changeEntries_row (ownerId=? AND entity=? AND key=? AND seq>?)",
      "transactions_occurred (ownerId=? AND occurredAt>? AND occurredAt<?)",
      "transactions_status (ownerId=? AND status=?)",
    ])
      expect(searches.join("; ")).toContain(columns);

    const plan = async (where: string) =>
      (
        await d1.db
          .prepare(`EXPLAIN QUERY PLAN SELECT * FROM transactions WHERE ownerId = 'a' ${where}`)
          .all<{ detail: string }>()
      ).results
        .map((step) => step.detail)
        .join("; ");
    expect(
      await plan("AND (occurredAt, id) < (1, 'b') ORDER BY occurredAt DESC, id DESC"),
    ).toMatch(/^SEARCH transactions USING INDEX transactions_occurred [^;]*$/);
    expect(await plan("AND payeeKey = 'p' ORDER BY occurredAt DESC")).toContain(
      "USING INDEX transactions_payee",
    );
  });

  test("fails on a stored row that breaks its schema, without quoting it", async () => {
    const alice = client(makeD1(d1.db));
    await alice.commit([addAccount("a"), addCategory("c")]);
    await d1.db.prepare("UPDATE categories SET kind = 'private words'").run();
    const error = await alice.go(Effect.flip(alice.store.categories()));
    expect(error).toMatchObject({
      _tag: "StoreError",
      operation: "categories",
      detail: "a stored row does not match its schema",
    });
    expect(JSON.stringify(error)).not.toContain("private words");
  });

  test("tells a lost connection apart from a bad row", async () => {
    const lost = Object.assign(new TypeError("private words"), {
      cause: Object.assign(new Error(), { code: "ECONNRESET" }),
    });
    const down = { prepare: () => { throw lost; } } as unknown as D1Database;
    const alice = client(makeD1(down));
    expect(await alice.go(Effect.flip(alice.store.categories()))).toMatchObject({
      detail: "the database call failed: TypeError ECONNRESET",
    });
  });

  test("rolls back the whole write when a row is refused", async () => {
    const alice = client(makeD1(d1.db));
    await d1.db
      .prepare(
        "CREATE TRIGGER refuse BEFORE INSERT ON accounts BEGIN SELECT RAISE(ABORT, 'no'); END",
      )
      .run();
    try {
      expect(await alice.rejected([addCategory("c"), addAccount("a")])).toMatchObject({
        _tag: "StoreError",
        operation: "append",
      });
      expect(await alice.log()).toEqual([]);
      expect(await alice.go(alice.store.categories())).toEqual([]);
    } finally {
      await d1.db.prepare("DROP TRIGGER refuse").run();
    }
  });
});
