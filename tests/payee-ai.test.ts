// @vitest-environment node
import { applyMigrations } from "../scripts/local-schema.mjs";
import type { D1Database } from "@cloudflare/workers-types";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { resolveCategories } from "../domain/groupSuggestion";
import { payeeKey } from "../domain/payee";
import { readHome } from "../worker/home";
import { categoryBook, readCategories, type CategoryRow } from "../worker/category-book";
import { classifyUnknownPayees } from "../worker/payee-ai";

const saved = (name: string, group: CategoryRow["group"], confirmed = 0): CategoryRow => ({
  name,
  group,
  confirmed,
  guessed: 0,
});
const guess = (name: string, group: CategoryRow["group"]): CategoryRow => ({
  name,
  group,
  confirmed: 0,
  guessed: 1,
});

describe("categoryBook", () => {
  test("fills hints.automatic from model guesses", () => {
    const { payees, hints } = categoryBook([guess("WARUNG SINAR", "food")]);
    expect(payees.size).toBe(0);
    expect(hints.automatic.get("WARUNG SINAR")).toBe("food");
  });

  test("a saved Payee beats a guess in either row order", () => {
    for (const rows of [
      [saved("SINAR", "bills"), guess("SINAR", "food")],
      [guess("SINAR", "food"), saved("SINAR", "bills")],
    ]) {
      const { payees, hints } = categoryBook(rows);
      expect(payees.get("SINAR")).toBe("bills");
      expect(hints.automatic.has("SINAR")).toBe(false);
    }
  });

  test("ignores own and people guesses", () => {
    const { hints } = categoryBook([guess("A", "own"), guess("B", "people"), guess("C", "gifts")]);
    expect([...hints.automatic]).toEqual([["C", "gifts"]]);
  });

  test("a guess reaches the effective group of an unsaved Payee", () => {
    const { payees, hints } = categoryBook([guess("TOKO SINAR", "shopping")]);
    const { effective } = resolveCategories([{ counterparty: "Toko Sinar" }], payees, hints);
    expect(effective.get("TOKO SINAR")).toBe("shopping");
  });
});

describe("payeeAiGroups in D1", () => {
  let runtime: Miniflare;
  let db: D1Database;
  const answer = (group: string, probability = 0.8) => ({
    model: "clef-flash",
    answers: { group: { type: "choice", choice: group, probabilities: { [group]: probability } } },
  });
  let respond: (state: { counterparty: string }) => unknown;
  const run = vi.fn(async (_model: string, input: Record<string, unknown>) =>
    respond(input.state as { counterparty: string }),
  );
  const env = () => ({ DB: db, AI: { run } as never });
  const cached = async () =>
    (
      await db
        .prepare('SELECT name, "group", confidence FROM payeeAiGroups ORDER BY name')
        .all<{ name: string; group: string | null; confidence: number | null }>()
    ).results;
  const revision = async (userId: string) =>
    (
      await db
        .prepare("SELECT revision FROM ownerHomeState WHERE userId = ?")
        .bind(userId)
        .first<{ revision: number }>()
    )?.revision ?? 0;

  let sequence = 0;
  async function seed(
    userId: string,
    counterparty: string,
    options: { direction?: string; bankTransfer?: boolean; receivedMoney?: boolean } = {},
  ) {
    const id = `tx-${++sequence}`;
    const occurredAt = Date.parse("2026-10-20T10:00:00+07:00") + sequence;
    await db.batch([
      db
        .prepare(
          `INSERT INTO inboundEmails (userId, _id, _creationTime, gmailMessageId, mailbox, "from", subject, receivedAt, parse)
           VALUES (?, ?, ?, ?, ?, 'bca@bca.co.id', 'Internet Transaction Journal', ?, ?)`,
        )
        .bind(
          userId,
          `email-${id}`,
          occurredAt,
          `msg-${id}`,
          `${userId}@gmail.example.com`,
          occurredAt,
          JSON.stringify({ status: "parsed", transactionId: id }),
        ),
      db
        .prepare(
          `INSERT INTO transactions
           (userId, _id, _creationTime, emailId, amountMinor, currency, direction, counterparty, payeeKey, occurredAt, parserId, reference, bankTransfer, receivedMoney)
           VALUES (?, ?, ?, ?, 4500000, 'IDR', ?, ?, ?, ?, 'bca', NULL, ?, ?)`,
        )
        .bind(
          userId,
          id,
          occurredAt,
          `email-${id}`,
          options.direction ?? "debit",
          counterparty,
          payeeKey(counterparty),
          occurredAt,
          Number(options.bankTransfer === true),
          Number(options.receivedMoney === true),
        ),
    ]);
  }

  const connect = (userId: string) =>
    db
      .prepare(
        `INSERT INTO gmailConnections (userId, id, emailAddress, sources, days, consentFrom, tokens, syncedThrough)
         VALUES (?, ?, ?, '["bca"]', 30, 0, 'v1.a.b', 0)`,
      )
      .bind(userId, `conn-${userId}`, `${userId}@gmail.example.com`)
      .run();

  beforeAll(async () => {
    runtime = new Miniflare({
      modules: true,
      script: "export default {fetch(){return new Response('ok')}}",
      compatibilityDate: "2026-07-30",
      d1Databases: ["DB"],
    });
    db = await runtime.getD1Database("DB");
    await applyMigrations(db);
  }, 30_000);

  afterAll(async () => {
    await runtime?.dispose();
  });

  beforeEach(async () => {
    await db.batch(
      [
        "payeeAiGroups",
        "transactions",
        "inboundEmails",
        "payees",
        "gmailConnections",
        "ownerDailySpending",
        "ownerHomeState",
      ].map((table) => db.prepare(`DELETE FROM ${table}`)),
    );
    run.mockClear();
    respond = () => answer("shopping");
    await connect("alice");
  });

  test("caches a group, sends only name, amount and currency, and feeds the category book", async () => {
    await seed("alice", "Zeta Gadget");
    await classifyUnknownPayees(env(), "alice", 10);

    expect(await cached()).toEqual([{ name: "ZETA GADGET", group: "shopping", confidence: 0.8 }]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][1].state).toEqual({
      counterparty: "ZETA GADGET",
      amountMinor: 4500000,
      currency: "IDR",
    });
    expect((await readCategories(db, "alice")).hints.automatic.get("ZETA GADGET")).toBe("shopping");
    expect((await readCategories(db, "bob")).hints.automatic.size).toBe(0);
  });

  test("skips saved, keyword, voted, transfer, income and cached names", async () => {
    await db
      .prepare(
        "INSERT INTO payees (userId, name, \"group\", ownerConfirmed) VALUES ('alice', 'KOPI KENANGAN', 'food', 1), ('alice', 'BENGKEL ANDI', 'transport', 1), ('alice', 'BENGKEL BUDI', 'transport', 1)",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO payeeAiGroups (userId, name, \"group\", confidence, model, createdAt) VALUES ('alice', 'OLD ASK', NULL, NULL, 'clef-flash', 1)",
      )
      .run();
    for (const name of [
      "Kopi Kenangan",
      "Indomaret Sudirman",
      "Bengkel Candra",
      "Old Ask",
      "Transfer Person",
    ])
      await seed("alice", name, { bankTransfer: name === "Transfer Person" });
    await seed("alice", "Salary Co", { direction: "credit", receivedMoney: true });
    await seed("alice", "Refund Shop", { direction: "credit" });
    await seed("alice", "Fresh Name");
    await seed("bob", "Bob Only Shop");

    await classifyUnknownPayees(env(), "alice", 10);

    expect(
      run.mock.calls.map(([, input]) => (input.state as { counterparty: string }).counterparty),
    ).toEqual(["FRESH NAME"]);
  });

  test("an abstention is cached as a null group and not asked again", async () => {
    respond = () => answer("unknown", 0.9);
    await seed("alice", "Opaque Trading");
    await classifyUnknownPayees(env(), "alice", 10);
    expect(await cached()).toEqual([{ name: "OPAQUE TRADING", group: null, confidence: null }]);
    expect((await readCategories(db, "alice")).hints.automatic.size).toBe(0);

    await classifyUnknownPayees(env(), "alice", 10);
    expect(run).toHaveBeenCalledTimes(1);
  });

  test("a model below the gate counts as an abstention; own and people never cache a group", async () => {
    respond = ({ counterparty }) =>
      counterparty === "LOW GATE" ? answer("food", 0.3) : answer("people", 0.95);
    await seed("alice", "Low Gate");
    await seed("alice", "Budi Santoso");
    await classifyUnknownPayees(env(), "alice", 10);
    expect(await cached()).toEqual([
      { name: "BUDI SANTOSO", group: null, confidence: null },
      { name: "LOW GATE", group: null, confidence: null },
    ]);
  });

  test("a throwing model call caches nothing, spares other names and never throws", async () => {
    respond = ({ counterparty }) => {
      if (counterparty === "BAD CALL") throw new Error("model outage");
      return answer("shopping");
    };
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await seed("alice", "Bad Call");
    await seed("alice", "Good Call");
    await expect(classifyUnknownPayees(env(), "alice", 10)).resolves.toBeUndefined();
    expect((await cached()).map(({ name }) => name)).toEqual(["GOOD CALL"]);

    await classifyUnknownPayees(env(), "alice", 10);
    expect(
      run.mock.calls.filter(
        ([, input]) => (input.state as { counterparty: string }).counterparty === "BAD CALL",
      ),
    ).toHaveLength(2);
    error.mockRestore();
  });

  test("respects the limit and the Owner, and does nothing without AI", async () => {
    for (const name of ["Alpha Mart", "Beta Mart", "Gamma Mart", "Delta Mart"])
      await seed("alice", name);
    await classifyUnknownPayees(env(), "alice", 2);
    expect(await cached()).toHaveLength(2);
    expect(run).toHaveBeenCalledTimes(2);

    await classifyUnknownPayees({ DB: db }, "alice", 10);
    expect(run).toHaveBeenCalledTimes(2);
  });

  test("writes nothing after the Gmail connection is gone", async () => {
    await seed("alice", "Late Answer");
    respond = () => {
      return answer("shopping");
    };
    run.mockImplementationOnce(async (_model, input) => {
      await db.prepare("DELETE FROM gmailConnections WHERE userId = 'alice'").run();
      return respond(input.state as { counterparty: string });
    });
    await classifyUnknownPayees(env(), "alice", 10);
    expect(await cached()).toEqual([]);

    await classifyUnknownPayees(env(), "alice", 10);
    expect(run).toHaveBeenCalledTimes(1);
  });

  test("a landed group bumps the Home revision; an abstention does not", async () => {
    const before = await revision("alice");
    await db
      .prepare(
        "INSERT INTO payeeAiGroups (userId, name, \"group\", confidence, model, createdAt) VALUES ('alice', 'NEGATIVE', NULL, NULL, 'clef-flash', 1)",
      )
      .run();
    expect(await revision("alice")).toBe(before);

    await db
      .prepare(
        "INSERT INTO payeeAiGroups (userId, name, \"group\", confidence, model, createdAt) VALUES ('alice', 'POSITIVE', 'food', 0.9, 'clef-flash', 1)",
      )
      .run();
    expect(await revision("alice")).toBe(before + 1);

    await db.prepare("UPDATE payeeAiGroups SET \"group\" = 'bills' WHERE name = 'NEGATIVE'").run();
    expect(await revision("alice")).toBe(before + 2);
  });

  test("Home shows the guessed group on a visible Transaction", async () => {
    await seed("alice", "Zeta Gadget");
    await classifyUnknownPayees(env(), "alice", 10);
    const home = await readHome(db, "alice", "2026-10-20");
    expect(home.transactions.map(({ group }) => group)).toEqual(["shopping"]);

    await db
      .prepare(
        "INSERT INTO payees (userId, name, \"group\", ownerConfirmed) VALUES ('alice', 'ZETA GADGET', 'bills', 1)",
      )
      .run();
    expect(
      (await readHome(db, "alice", "2026-10-20")).transactions.map(({ group }) => group),
    ).toEqual(["bills"]);
  });
});
