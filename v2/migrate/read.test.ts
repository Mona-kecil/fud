import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { MigrationError } from "./errors.ts";
import { bindingQuery, httpQuery, readRaw, type Query } from "./read.ts";
import {
  ALICE,
  ASOF,
  BOB,
  gmailConnection,
  guess,
  merge,
  openWorlds,
  payee,
  payment,
  rules,
  type Worlds,
} from "./testing.ts";
import { decodeDump, tableNames } from "./v1.ts";

let worlds: Worlds;
beforeAll(async () => {
  worlds = await openWorlds();
});
afterAll(() => worlds.dispose());
beforeEach(() => worlds.clearV1());

const seeded = () =>
  worlds.seed(
    merge(
      payment("t1"),
      payment("t2", { userId: BOB }),
      payment("t3"),
      payment("t4"),
      payment("t5"),
      {
        payees: [payee("WARUNG REKAAN", "food"), payee("WARUNG REKAAN", "bills", BOB)],
        payeeAiGroups: [guess("PELITA REKAAN", { suggestion: "health" })],
        ownerSpendingRules: [rules(1, 250_000), rules(2, 500_000), rules(10, 750_000)],
        gmailConnections: [gmailConnection()],
      },
    ),
  );

const read = (query: Query, over: { tokens?: boolean; pageSize?: number } = {}) =>
  readRaw(query, { tokens: false, asOf: ASOF, ...over });

/** The HTTP API, answered by the test's V1 D1. */
function fakeApi(over: { fail?: boolean } = {}) {
  const sent: Array<{ url: string; auth: string | null; sql: string; params: unknown[] }> = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const { batch } = JSON.parse(String(init?.body)) as {
      batch: Array<{ sql: string; params: string[] }>;
    };
    for (const { sql, params } of batch)
      sent.push({
        url: String(url),
        auth: new Headers(init?.headers).get("Authorization"),
        sql,
        params,
      });
    if (over.fail)
      return Response.json(
        { success: false, result: null, errors: [{ code: 7500, message: "secret value 123" }] },
        { status: 400 },
      );
    const results = await worlds.v1.batch(
      batch.map(({ sql, params }) => worlds.v1.prepare(sql).bind(...params)),
    );
    return Response.json({
      success: true,
      errors: [],
      result: results.map((entry) => ({ success: true, results: entry.results })),
    });
  };
  return { sent, fetch: fetch as typeof globalThis.fetch };
}

const api = (fake: ReturnType<typeof fakeApi>) =>
  httpQuery({ accountId: "acct", databaseId: "db", token: "token-contoh", fetch: fake.fetch });

describe("reading V1", () => {
  test("every table is read, with JSON columns decoded", async () => {
    await seeded();
    const dump = decodeDump(await read(bindingQuery(worlds.v1)));
    expect(Object.keys(dump.tables)).toEqual(tableNames);
    expect(dump.tables.transactions.map(({ userId, _id }) => `${userId}/${_id}`)).toEqual([
      `${ALICE}/t1`,
      `${ALICE}/t3`,
      `${ALICE}/t4`,
      `${ALICE}/t5`,
      `${BOB}/t2`,
    ]);
    expect(dump.tables.ownerSpendingRules.map(({ revision }) => revision)).toEqual([1, 2, 10]);
    expect(dump.tables.ownerDailySpending.length).toBeGreaterThan(0);
  });

  test("small pages read the same rows as one large page", async () => {
    await seeded();
    const whole = await read(bindingQuery(worlds.v1));
    const paged = await read(bindingQuery(worlds.v1), { pageSize: 2 });
    expect(paged).toEqual(whole);
  });

  test("Gmail tokens are selected only when asked", async () => {
    await seeded();
    const without = await read(bindingQuery(worlds.v1));
    expect(without.tables.gmailConnections[0]).not.toHaveProperty("tokens");
    expect(without.hasTokens).toBe(false);
    const withTokens = await read(bindingQuery(worlds.v1), { tokens: true });
    expect(withTokens.tables.gmailConnections[0]).toHaveProperty("tokens", "sealed-token-contoh");
    expect(withTokens.hasTokens).toBe(true);
  });

  test("a table this migration does not know stops the read", async () => {
    await worlds.v1.prepare("CREATE TABLE savings (userId TEXT)").run();
    try {
      await expect(read(bindingQuery(worlds.v1))).rejects.toMatchObject({
        rule: "v1.table.unknown",
        row: "savings",
      });
    } finally {
      await worlds.v1.prepare("DROP TABLE savings").run();
    }
  });

  test.each([
    ["a new transaction", () => worlds.seed(payment("t9"))],
    [
      "an edited Payee",
      () =>
        worlds.v1
          .prepare("UPDATE payees SET ownerConfirmed = 0 WHERE userId = ?")
          .bind(ALICE)
          .run()
          .then(() => worlds.v1.prepare("UPDATE payees SET \"group\" = 'rent'").run()),
    ],
  ])("%s during the read stops it", async (_name, write) => {
    await seeded();
    const inner = bindingQuery(worlds.v1);
    let calls = 0;
    const racing: Query = async (statements) => {
      const rows = await inner(statements);
      if (++calls === 2) await write();
      return rows;
    };
    await expect(read(racing, { pageSize: 2 })).rejects.toMatchObject({ rule: "v1.changed" });
  });
});

describe("the HTTP reader", () => {
  test("reads the same rows as the binding, with SELECT only and the token", async () => {
    await seeded();
    const fake = fakeApi();
    expect(await read(api(fake), { pageSize: 3 })).toEqual(
      await read(bindingQuery(worlds.v1), { pageSize: 3 }),
    );
    expect(fake.sent.every(({ sql }) => /^SELECT /.test(sql) && !sql.includes(";"))).toBe(true);
    expect(fake.sent.every(({ sql }) => !sql.includes("tokens"))).toBe(true);
    expect(fake.sent[0]).toMatchObject({
      url: "https://api.cloudflare.com/client/v4/accounts/acct/d1/database/db/query",
      auth: "Bearer token-contoh",
    });
    expect(fake.sent.flatMap(({ params }) => params).every((p) => typeof p === "string")).toBe(true);
  });

  test.each([
    "DELETE FROM transactions",
    "UPDATE payees SET name = 'x'",
    "  insert into payees values (1)",
    "SELECT 1; DELETE FROM transactions",
    "WITH a AS (SELECT 1) DELETE FROM transactions",
    "PRAGMA writable_schema = 1",
  ])("refuses to send %s", async (sql) => {
    const fake = fakeApi();
    await expect(api(fake)([{ sql }])).rejects.toBeInstanceOf(MigrationError);
    await expect(bindingQuery(worlds.v1)([{ sql }])).rejects.toBeInstanceOf(MigrationError);
    expect(fake.sent).toEqual([]);
  });

  test("an API error reports its code and quotes nothing", async () => {
    const error = await api(fakeApi({ fail: true }))([{ sql: "SELECT 1" }]).catch((e) => e);
    expect(error).toMatchObject({ rule: "v1.http", row: "400/7500" });
    expect(error.message).not.toContain("secret");
    expect(error.message).not.toContain("token-contoh");
  });
});
