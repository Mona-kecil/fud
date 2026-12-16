// @vitest-environment node
import { applyMigrations } from "../scripts/local-schema.mjs";
import type { D1Database } from "@cloudflare/workers-types";
import { Miniflare } from "miniflare";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { resolveCategories } from "../domain/groupSuggestion";
import type { GroupId } from "../domain/groups";
import { payeeKey } from "../domain/payee";
import { readHome } from "../worker/home";
import { categoryBook, readCategories, type CategoryRow } from "../worker/category-book";
import { classifyUnknownPayees, resolveGroupSuggestion } from "../worker/payee-ai";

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

const MODEL = "gemini-3.5-flash-lite/owner-examples-v1";

describe("payeeAiGroups in D1", () => {
  let runtime: Miniflare;
  let db: D1Database;
  type Reply = unknown | Response;
  const reply = (entries: unknown): Response =>
    Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(entries) }] } }] });
  // The prompt lists each asked name as "- NAME (Rp 45.000)" after one blank line.
  const asked = (prompt: string) =>
    prompt
      .split("\n\n")[1]
      .split("\n")
      .map((line) => line.replace(/^- /, "").replace(/ \(.*\)$/, ""));
  const answerAll = (group: string | null) => (names: string[]) =>
    names.map((name) => ({ name, group }));
  let respond: (names: string[], prompt: string) => Reply;
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const prompt = JSON.parse(init.body as string).contents[0].parts[0].text as string;
    const out = respond(asked(prompt), prompt);
    return out instanceof Response ? out : reply(out);
  });
  const prompts = () =>
    fetchMock.mock.calls.map(
      ([, init]) => JSON.parse(init.body as string).contents[0].parts[0].text as string,
    );
  const env = () => ({ DB: db, GEMINI_API_KEY: "test-key" });
  const cached = async () =>
    (
      await db
        .prepare('SELECT name, "group", confidence, model FROM payeeAiGroups ORDER BY name')
        .all<{ name: string; group: string | null; confidence: number | null; model: string }>()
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
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
    respond = answerAll("shopping");
    await connect("alice");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("caches a group, sends only name, amount and currency, and feeds the category book", async () => {
    await seed("alice", "Zeta Gadget");
    await classifyUnknownPayees(env(), "alice", 10);

    expect(await cached()).toEqual([
      { name: "ZETA GADGET", group: "shopping", confidence: null, model: MODEL },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain("/models/gemini-3.5-flash-lite:generateContent");
    expect(new Headers(init.headers).get("x-goog-api-key")).toBe("test-key");
    const body = JSON.parse(init.body as string);
    expect(body.generationConfig).toMatchObject({
      temperature: 0,
      thinkingConfig: { thinkingLevel: "MINIMAL" },
    });
    expect(asked(prompts()[0])).toEqual(["ZETA GADGET"]);
    expect(prompts()[0]).toContain("- ZETA GADGET (Rp 45.000)");
    expect(prompts()[0]).not.toContain("alice");
    expect((await readCategories(db, "alice")).hints.automatic.get("ZETA GADGET")).toBe("shopping");
    expect((await readCategories(db, "bob")).hints.automatic.size).toBe(0);
  });

  test("shows the Owner's saved Payees as examples, never My accounts or the asked names", async () => {
    await db
      .prepare(
        "INSERT INTO payees (userId, name, \"group\", ownerConfirmed) VALUES ('alice', 'KOPI SENJA', 'food', 1), ('alice', 'KLINIK BUDI', 'health', 1), ('alice', 'BCA TABUNGAN', 'own', 1), ('bob', 'BOB ONLY SHOP', 'bills', 1)",
      )
      .run();
    await seed("alice", "Fresh Name");
    await classifyUnknownPayees(env(), "alice", 10);

    const [prompt] = prompts();
    expect(prompt).toContain("KOPI SENJA -> food");
    expect(prompt).toContain("KLINIK BUDI -> health");
    expect(prompt).not.toContain("BCA TABUNGAN");
    expect(prompt).not.toContain("BOB ONLY SHOP");
    expect(prompt).not.toMatch(/FRESH NAME ->/);
    expect(prompt).not.toContain("own (");
  });

  test("skips saved, keyword, voted, transfer, income and names already asked under this version", async () => {
    await db
      .prepare(
        "INSERT INTO payees (userId, name, \"group\", ownerConfirmed) VALUES ('alice', 'KOPI KENANGAN', 'food', 1), ('alice', 'BENGKEL ANDI', 'transport', 1), ('alice', 'BENGKEL BUDI', 'transport', 1)",
      )
      .run();
    await db
      .prepare(
        `INSERT INTO payeeAiGroups (userId, name, "group", confidence, model, createdAt) VALUES ('alice', 'OLD ASK', NULL, NULL, '${MODEL}', 1)`,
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

    expect(prompts().flatMap(asked)).toEqual(["FRESH NAME"]);
  });

  test("unsure and people answers cache a null group and are not asked again", async () => {
    respond = (names) =>
      names.map((name) => ({ name, group: name === "BUDI SANTOSO" ? "people" : null }));
    await seed("alice", "Opaque Trading");
    await seed("alice", "Budi Santoso");
    await classifyUnknownPayees(env(), "alice", 10);
    expect(await cached()).toEqual([
      { name: "BUDI SANTOSO", group: null, confidence: null, model: MODEL },
      { name: "OPAQUE TRADING", group: null, confidence: null, model: MODEL },
    ]);
    expect((await readCategories(db, "alice")).hints.automatic.size).toBe(0);

    await classifyUnknownPayees(env(), "alice", 10);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("matches answers by exact name and falls back to position", async () => {
    respond = () => [
      { name: "BETA MART", group: "groceries" },
      { name: "SOMETHING ELSE", group: "bills" },
    ];
    await seed("alice", "Alpha Mart");
    await seed("alice", "Beta Mart");
    await classifyUnknownPayees(env(), "alice", 10);
    const rows = await cached();
    expect(rows.find(({ name }) => name === "BETA MART")?.group).toBe("groceries");
    // Newest first, so ALPHA MART sits at position 1 and has no entry by name.
    expect(rows.find(({ name }) => name === "ALPHA MART")?.group).toBe("bills");
  });

  test("an HTTP 500 caches nothing and the names stay due", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    respond = () => new Response("boom", { status: 500 });
    await seed("alice", "Bad Call");
    await expect(classifyUnknownPayees(env(), "alice", 10)).resolves.toBeUndefined();
    expect(await cached()).toEqual([]);

    respond = answerAll("shopping");
    await classifyUnknownPayees(env(), "alice", 10);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((await cached()).map(({ name }) => name)).toEqual(["BAD CALL"]);
    error.mockRestore();
  });

  test.each([
    [
      "text that is not JSON",
      () => Response.json({ candidates: [{ content: { parts: [{ text: "oops" }] } }] }),
    ],
    ["JSON that is not a list", () => reply({ name: "BAD CALL", group: "food" })],
    ["a body with no candidates", () => Response.json({})],
  ])("%s caches nothing", async (_label, bad) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    respond = bad;
    await seed("alice", "Bad Call");
    await classifyUnknownPayees(env(), "alice", 10);
    expect(await cached()).toEqual([]);
    error.mockRestore();
  });

  test("a network failure caches nothing and never throws", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockRejectedValueOnce(new TypeError("network"));
    await seed("alice", "Bad Call");
    await expect(classifyUnknownPayees(env(), "alice", 10)).resolves.toBeUndefined();
    expect(await cached()).toEqual([]);
    error.mockRestore();
  });

  test("does nothing without a Gemini key", async () => {
    await seed("alice", "Alpha Mart");
    await classifyUnknownPayees({ DB: db }, "alice", 10);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await cached()).toEqual([]);
  });

  test("asks again about answers cached under an older model id and overwrites them", async () => {
    await db
      .prepare(
        "INSERT INTO payeeAiGroups (userId, name, \"group\", confidence, model, createdAt) VALUES ('alice', 'ABSTAINED', NULL, NULL, '@cf/cloudflare/clef-flash', 1), ('alice', 'WRONG', 'food', 0.9, '@cf/cloudflare/clef-flash', 1)",
      )
      .run();
    await seed("alice", "Abstained");
    await seed("alice", "Wrong");
    respond = (names) =>
      names.map((name) => ({ name, group: name === "ABSTAINED" ? "transport" : null }));
    await classifyUnknownPayees(env(), "alice", 10);

    expect(await cached()).toEqual([
      { name: "ABSTAINED", group: "transport", confidence: null, model: MODEL },
      { name: "WRONG", group: null, confidence: null, model: MODEL },
    ]);
  });

  test("a changed GEMINI_MODEL asks again under its own id", async () => {
    await seed("alice", "Alpha Mart");
    await classifyUnknownPayees(env(), "alice", 10);
    await classifyUnknownPayees({ ...env(), GEMINI_MODEL: "gemini-next" }, "alice", 10);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toContain("/models/gemini-next:generateContent");
    expect((await cached())[0].model).toBe("gemini-next/owner-examples-v1");
  });

  test("sends at most 25 names per call and respects the limit and the Owner", async () => {
    for (let i = 0; i < 30; i++) await seed("alice", `Mart ${String(i).padStart(2, "0")}`);
    await seed("bob", "Bob Only Shop");
    await classifyUnknownPayees(env(), "alice", 30);
    expect(
      prompts()
        .map((prompt) => asked(prompt).length)
        .sort((a, b) => a - b),
    ).toEqual([5, 25]);
    expect(await cached()).toHaveLength(30);

    await classifyUnknownPayees(env(), "bob", 10);
    expect((await cached()).filter(({ name }) => name === "BOB ONLY SHOP")).toEqual([]);

    await seed("alice", "Extra One");
    await seed("alice", "Extra Two");
    await seed("alice", "Extra Three");
    fetchMock.mockClear();
    await classifyUnknownPayees(env(), "alice", 2);
    expect(prompts().flatMap(asked)).toHaveLength(2);
  });

  test("writes nothing after the Gmail connection is gone", async () => {
    await seed("alice", "Late Answer");
    fetchMock.mockImplementationOnce(async (_url, init) => {
      await db.prepare("DELETE FROM gmailConnections WHERE userId = 'alice'").run();
      const prompt = JSON.parse(init.body as string).contents[0].parts[0].text as string;
      return reply(answerAll("shopping")(asked(prompt)));
    });
    await classifyUnknownPayees(env(), "alice", 10);
    expect(await cached()).toEqual([]);

    await classifyUnknownPayees(env(), "alice", 10);
    expect(fetchMock).toHaveBeenCalledTimes(1);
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

  describe("resolveGroupSuggestion", () => {
    const payees = new Map<string, GroupId>();
    const known = new Map<string, GroupId>([["KOPI KENANGAN", "food"]]);

    test("asks Gemini with the Owner's examples and reports source gemini", async () => {
      await db
        .prepare(
          "INSERT INTO payees (userId, name, \"group\", ownerConfirmed) VALUES ('alice', 'KLINIK BUDI', 'health', 1)",
        )
        .run();
      respond = answerAll("food");
      const out = await resolveGroupSuggestion(env(), "alice", "Bakmi GM Plaza", known, {
        amountMinor: 4500000,
        currency: "IDR",
      });
      expect(out).toEqual({
        payeeKey: "BAKMI GM PLAZA",
        groupId: "food",
        source: "gemini",
        confidence: null,
      });
      expect(prompts()[0]).toContain("KLINIK BUDI -> health");
      expect(prompts()[0]).toContain("- BAKMI GM PLAZA (Rp 45.000)");
    });

    test("prefers a saved or keyword match without calling Gemini", async () => {
      expect(await resolveGroupSuggestion(env(), "alice", "Indomaret Sudirman", known)).toEqual({
        payeeKey: "INDOMARET SUDIRMAN",
        groupId: "groceries",
        source: "deterministic",
        confidence: 1,
      });
      expect((await resolveGroupSuggestion(env(), "alice", "kopi kenangan", known)).groupId).toBe(
        "food",
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    test("an unsure answer, an outage or a missing key gives no suggestion", async () => {
      const none = { payeeKey: "BAKMI GM PLAZA", groupId: null, source: "none", confidence: null };
      respond = answerAll(null);
      expect(await resolveGroupSuggestion(env(), "alice", "Bakmi GM Plaza", payees)).toEqual(none);
      respond = answerAll("people");
      expect(await resolveGroupSuggestion(env(), "alice", "Bakmi GM Plaza", payees)).toEqual(none);
      respond = () => new Response("boom", { status: 500 });
      expect(await resolveGroupSuggestion(env(), "alice", "Bakmi GM Plaza", payees)).toEqual(none);
      fetchMock.mockClear();
      expect(await resolveGroupSuggestion({ DB: db }, "alice", "Bakmi GM Plaza", payees)).toEqual(
        none,
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    test("hides a saved My accounts Payee unless the caller allows it", async () => {
      const own = new Map<string, GroupId>([["BCA TABUNGAN", "own"]]);
      expect(
        (await resolveGroupSuggestion(env(), "alice", "BCA Tabungan", own)).groupId,
      ).toBeNull();
      expect(
        (await resolveGroupSuggestion(env(), "alice", "BCA Tabungan", own, { allowOwn: true }))
          .groupId,
      ).toBe("own");
    });
  });
});
