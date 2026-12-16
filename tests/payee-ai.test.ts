// @vitest-environment node
import { applyMigrations } from "../scripts/local-schema.mjs";
import type { D1Database } from "@cloudflare/workers-types";
import { Miniflare } from "miniflare";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { resolveCategories } from "../domain/groupSuggestion";
import type { GroupId } from "../domain/groups";
import { payeeKey } from "../domain/payee";
import { readHome } from "../worker/home";
import { Ledger } from "../worker/ledger";
import { categoryBook, readCategories, type CategoryRow } from "../worker/category-book";
import { classifyUnknownPayees, resolveGroupSuggestion } from "../worker/payee-ai";

const saved = (name: string, group: CategoryRow["group"], confirmed = 0): CategoryRow => ({
  name,
  group,
  suggestion: null,
  confirmed,
  guessed: 0,
});
const guess = (name: string, group: CategoryRow["group"]): CategoryRow => ({
  name,
  group,
  suggestion: null,
  confirmed: 0,
  guessed: 1,
});
const offer = (name: string, suggestion: CategoryRow["suggestion"]): CategoryRow => ({
  name,
  group: null,
  suggestion,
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

  test("fills hints.suggested from offered first choices, skipping own and people", () => {
    const { payees, hints } = categoryBook([
      offer("JUMPSTART", "food"),
      offer("A", "own"),
      offer("B", "people"),
    ]);
    expect(payees.size).toBe(0);
    expect(hints.automatic.size).toBe(0);
    expect([...hints.suggested]).toEqual([["JUMPSTART", "food"]]);
  });

  test("a saved Payee beats a suggestion in either row order", () => {
    for (const rows of [
      [saved("SINAR", "bills"), offer("SINAR", "food")],
      [offer("SINAR", "food"), saved("SINAR", "bills")],
    ]) {
      const { payees, hints } = categoryBook(rows);
      expect(payees.get("SINAR")).toBe("bills");
      expect(hints.suggested.has("SINAR")).toBe(false);
    }
  });

  test("a guess reaches the effective group of an unsaved Payee", () => {
    const { payees, hints } = categoryBook([guess("TOKO SINAR", "shopping")]);
    const { effective } = resolveCategories([{ counterparty: "Toko Sinar" }], payees, hints);
    expect(effective.get("TOKO SINAR")).toBe("shopping");
  });
});

const MODEL = "gemini-decision-2/owner-examples-v2";

type DecisionRequest = {
  model: string;
  input: string;
  questions: Record<
    string,
    { type: string; instructions: string; criteria: Record<string, string> }
  >;
};
type ChoiceSpec = { choice: string; confidence: number };

describe("payeeAiGroups in D1", () => {
  let runtime: Miniflare;
  let db: D1Database;
  type Reply = Record<string, ChoiceSpec> | Response;

  const parseReq = (init: RequestInit) => JSON.parse(init.body as string) as DecisionRequest;
  const askedEntries = (req: DecisionRequest) =>
    Object.entries(req.questions).map(([key, q]) => {
      const match = /: ([^?]+?)(?: \(.*\))?\?$/.exec(q.instructions);
      return { key, name: match?.[1] ?? q.instructions, instructions: q.instructions };
    });
  const reply = (answers: Record<string, ChoiceSpec>): Response =>
    Response.json({
      answers: Object.fromEntries(
        Object.entries(answers).map(([key, { choice, confidence }]) => [
          key,
          { type: "choice", choice, confidence, probabilities: { [choice]: confidence } },
        ]),
      ),
      usage: { total_input_tokens: 100, total_output_tokens: 0, total_tokens: 100 },
    });
  const answerAll =
    (choice: string, confidence = 0.85) =>
    (req: DecisionRequest) =>
      Object.fromEntries(askedEntries(req).map(({ key }) => [key, { choice, confidence }]));

  let respond: (req: DecisionRequest) => Reply;
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const req = parseReq(init);
    const out = respond(req);
    return out instanceof Response ? out : reply(out);
  });
  const requests = () => fetchMock.mock.calls.map(([, init]) => parseReq(init));
  const env = () => ({ DB: db, GEMINI_API_KEY: "test-key" });
  const cached = async () =>
    (
      await db
        .prepare(
          'SELECT name, "group", suggestion, confidence, model FROM payeeAiGroups ORDER BY name',
        )
        .all<{
          name: string;
          group: string | null;
          suggestion: string | null;
          confidence: number | null;
          model: string;
        }>()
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
    respond = answerAll("shopping", 0.88);
    await connect("alice");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("caches a group and confidence via Decisions API, sends only name, amount and currency, and feeds the category book", async () => {
    await seed("alice", "Zeta Gadget");
    await classifyUnknownPayees(env(), "alice", 10);

    expect(await cached()).toEqual([
      {
        name: "ZETA GADGET",
        group: "shopping",
        suggestion: null,
        confidence: 0.88,
        model: MODEL,
      },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/decisions");
    expect(new Headers(init.headers).get("x-goog-api-key")).toBe("test-key");
    const req = requests()[0];
    expect(req.model).toBe("gemini-decision-2");
    expect(askedEntries(req).map(({ name }) => name)).toEqual(["ZETA GADGET"]);
    expect(req.questions.p_0.instructions).toContain("ZETA GADGET (Rp 45.000)");
    expect(req.questions.p_0.criteria).not.toHaveProperty("own");
    expect(req.input).not.toContain("alice");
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

    const [req] = requests();
    expect(req.input).toContain("KOPI SENJA -> food");
    expect(req.input).toContain("KLINIK BUDI -> health");
    expect(req.input).not.toContain("BCA TABUNGAN");
    expect(req.input).not.toContain("BOB ONLY SHOP");
    expect(req.input).not.toMatch(/FRESH NAME ->/);
    expect(req.input).not.toContain("- own:");
  });

  test("skips saved, keyword, voted, transfer, income and names already asked under this version", async () => {
    await db
      .prepare(
        "INSERT INTO payees (userId, name, \"group\", ownerConfirmed) VALUES ('alice', 'KOPI KENANGAN', 'food', 1), ('alice', 'BENGKEL ANDI', 'transport', 1), ('alice', 'BENGKEL BUDI', 'transport', 1)",
      )
      .run();
    await db
      .prepare(
        `INSERT INTO payeeAiGroups (userId, name, "group", confidence, model, createdAt) VALUES ('alice', 'OLD ASK', NULL, 0.35, '${MODEL}', 1)`,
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

    expect(requests().flatMap((req) => askedEntries(req).map(({ name }) => name))).toEqual([
      "FRESH NAME",
    ]);
  });

  test("a middling answer caches its first choice as a suggestion, never as a group", async () => {
    respond = answerAll("food", 0.4);
    await seed("alice", "Opaque Trading");
    await classifyUnknownPayees(env(), "alice", 10);
    expect(await cached()).toEqual([
      {
        name: "OPAQUE TRADING",
        group: null,
        suggestion: "food",
        confidence: 0.4,
        model: MODEL,
      },
    ]);
    const { hints, payees } = await readCategories(db, "alice");
    expect(hints.automatic.size).toBe(0);
    expect(payees.size).toBe(0);
    expect(hints.suggested.get("OPAQUE TRADING")).toBe("food");
  });

  test("the Payee view offers the suggestion without applying it", async () => {
    respond = answerAll("food", 0.4);
    await seed("alice", "Opaque Trading");
    await classifyUnknownPayees(env(), "alice", 10);

    const payee = await new Ledger(db, "alice").payee("OPAQUE TRADING", "2026-10-20");
    expect(payee).toMatchObject({ group: null, suggestedGroup: "food" });
    expect(payee).not.toHaveProperty("automaticGroup");
    const home = await readHome(db, "alice", "2026-10-20");
    expect(home.transactions.map(({ group }) => group)).toEqual([null]);
    expect(
      (await new Ledger(db, "bob").payee("OPAQUE TRADING", "2026-10-20")).suggestedGroup,
    ).toBeNull();
  });

  test("an answer at the confidence line is grouped with no suggestion", async () => {
    respond = answerAll("food", 0.9);
    await seed("alice", "Opaque Trading");
    await classifyUnknownPayees(env(), "alice", 10);
    expect(await cached()).toEqual([
      {
        name: "OPAQUE TRADING",
        group: "food",
        suggestion: null,
        confidence: 0.9,
        model: MODEL,
      },
    ]);
    expect((await readCategories(db, "alice")).hints.suggested.size).toBe(0);
  });

  test("weak and people answers cache neither group nor suggestion and are not asked again", async () => {
    respond = (req) =>
      Object.fromEntries(
        askedEntries(req).map(({ key, name }) => [
          key,
          name === "BUDI SANTOSO"
            ? { choice: "people", confidence: 0.8 }
            : { choice: "shopping", confidence: 0.1 },
        ]),
      );
    await seed("alice", "Opaque Trading");
    await seed("alice", "Budi Santoso");
    await classifyUnknownPayees(env(), "alice", 10);
    expect(await cached()).toEqual([
      { name: "BUDI SANTOSO", group: null, suggestion: null, confidence: 0.8, model: MODEL },
      { name: "OPAQUE TRADING", group: null, suggestion: null, confidence: 0.1, model: MODEL },
    ]);
    const { hints } = await readCategories(db, "alice");
    expect(hints.automatic.size).toBe(0);
    expect(hints.suggested.size).toBe(0);

    await classifyUnknownPayees(env(), "alice", 10);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("the hourly backfill asks again about answers cached under the previous prompt version", async () => {
    await db
      .prepare(
        `INSERT INTO payeeAiGroups (userId, name, "group", confidence, model, createdAt)
         VALUES ('alice', 'OLD ASK', NULL, 0.4, 'gemini-decision-2/owner-examples-v1', 1)`,
      )
      .run();
    await seed("alice", "Old Ask");
    respond = answerAll("food", 0.4);
    await classifyUnknownPayees(env(), "alice", 10);
    expect(await cached()).toEqual([
      { name: "OLD ASK", group: null, suggestion: "food", confidence: 0.4, model: MODEL },
    ]);
  });

  test("maps each parallel question key p_0..p_n to its matching Payee", async () => {
    respond = (req) =>
      Object.fromEntries(
        askedEntries(req).map(({ key, name }) => [
          key,
          name === "BETA MART"
            ? { choice: "groceries", confidence: 0.91 }
            : { choice: "bills", confidence: 0.72 },
        ]),
      );
    await seed("alice", "Alpha Mart");
    await seed("alice", "Beta Mart");
    await classifyUnknownPayees(env(), "alice", 10);
    const rows = await cached();
    expect(rows.find(({ name }) => name === "BETA MART")).toMatchObject({
      group: "groceries",
      confidence: 0.91,
    });
    expect(rows.find(({ name }) => name === "ALPHA MART")).toMatchObject({
      group: "bills",
      confidence: 0.72,
    });
  });

  test("an HTTP 500 caches nothing and the names stay due", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    respond = () => new Response("boom", { status: 500 });
    await seed("alice", "Bad Call");
    await expect(classifyUnknownPayees(env(), "alice", 10)).resolves.toBeUndefined();
    expect(await cached()).toEqual([]);
    expect(error).toHaveBeenCalledWith("fud_payee_ai_failed", "http_500_unknown");

    respond = answerAll("shopping", 0.85);
    await classifyUnknownPayees(env(), "alice", 10);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((await cached()).map(({ name }) => name)).toEqual(["BAD CALL"]);
    error.mockRestore();
  });

  test.each([
    ["a body with no answers", () => Response.json({})],
    ["a missing question key", () => Response.json({ answers: {} })],
    [
      "an answer with wrong type",
      () => Response.json({ answers: { p_0: { type: "noul", noul: 0.8, confidence: 0.8 } } }),
    ],
    [
      "a confidence out of bounds",
      () =>
        Response.json({ answers: { p_0: { type: "choice", choice: "food", confidence: 1.5 } } }),
    ],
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
    expect(error).toHaveBeenCalledWith("fud_payee_ai_failed", "network");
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
        "INSERT INTO payeeAiGroups (userId, name, \"group\", confidence, model, createdAt) VALUES ('alice', 'ABSTAINED', NULL, NULL, 'gemini-3.5-flash-lite/owner-examples-v1', 1), ('alice', 'WRONG', 'food', NULL, '@cf/cloudflare/clef-flash', 1)",
      )
      .run();
    await seed("alice", "Abstained");
    await seed("alice", "Wrong");
    respond = (req) =>
      Object.fromEntries(
        askedEntries(req).map(({ key, name }) => [
          key,
          name === "ABSTAINED"
            ? { choice: "transport", confidence: 0.81 }
            : { choice: "food", confidence: 0.35 },
        ]),
      );
    await classifyUnknownPayees(env(), "alice", 10);

    expect(await cached()).toEqual([
      { name: "ABSTAINED", group: "transport", suggestion: null, confidence: 0.81, model: MODEL },
      { name: "WRONG", group: null, suggestion: "food", confidence: 0.35, model: MODEL },
    ]);
  });

  test("a changed GEMINI_DECISION_MODEL asks again under its own id", async () => {
    await seed("alice", "Alpha Mart");
    await classifyUnknownPayees(env(), "alice", 10);
    await classifyUnknownPayees(
      { ...env(), GEMINI_DECISION_MODEL: "gemini-decision-1" },
      "alice",
      10,
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(requests()[1].model).toBe("gemini-decision-1");
    expect((await cached())[0].model).toBe("gemini-decision-1/owner-examples-v2");
  });

  test("sends at most 300 names per call and respects the limit and the Owner", async () => {
    for (let i = 0; i < 305; i++) await seed("alice", `Mart ${String(i).padStart(3, "0")}`);
    await seed("bob", "Bob Only Shop");
    await classifyUnknownPayees(env(), "alice", 305);
    expect(
      requests()
        .map((req) => Object.keys(req.questions).length)
        .sort((a, b) => a - b),
    ).toEqual([5, 300]);
    expect(await cached()).toHaveLength(305);

    await classifyUnknownPayees(env(), "bob", 10);
    expect((await cached()).filter(({ name }) => name === "BOB ONLY SHOP")).toEqual([]);

    await seed("alice", "Extra One");
    await seed("alice", "Extra Two");
    await seed("alice", "Extra Three");
    fetchMock.mockClear();
    await classifyUnknownPayees(env(), "alice", 2);
    expect(requests().flatMap((req) => Object.keys(req.questions))).toHaveLength(2);
  }, 30_000);

  test("a deployed Worker asks through the Gemini egress binding and logs Google's error status", async () => {
    await seed("alice", "Egress Mart");
    const egress = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json(
        { error: { status: "FAILED_PRECONDITION", message: "User location is not supported." } },
        { status: 400 },
      ),
    );
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await classifyUnknownPayees(
      { ...env(), GEMINI_EGRESS: { fetch: egress } as never },
      "alice",
      10,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(egress.mock.calls[0][0]).toBe(
      "https://generativelanguage.googleapis.com/v1beta/decisions",
    );
    expect(logged).toHaveBeenCalledWith("fud_payee_ai_failed", "http_400_FAILED_PRECONDITION");
    expect(JSON.stringify(logged.mock.calls)).not.toContain("location");
    logged.mockRestore();
    expect(await cached()).toEqual([]);
  });

  test("writes nothing after the Gmail connection is gone", async () => {
    await seed("alice", "Late Answer");
    fetchMock.mockImplementationOnce(async (_url, init) => {
      await db.prepare("DELETE FROM gmailConnections WHERE userId = 'alice'").run();
      return reply(answerAll("shopping", 0.9)(parseReq(init)));
    });
    await classifyUnknownPayees(env(), "alice", 10);
    expect(await cached()).toEqual([]);

    await classifyUnknownPayees(env(), "alice", 10);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("a landed group bumps the Home revision; an abstention or a suggestion does not", async () => {
    const before = await revision("alice");
    await db
      .prepare(
        "INSERT INTO payeeAiGroups (userId, name, \"group\", suggestion, confidence, model, createdAt) VALUES ('alice', 'OFFERED', NULL, 'food', 0.4, 'gemini-decision-2/owner-examples-v2', 1)",
      )
      .run();
    expect(await revision("alice")).toBe(before);
    await db
      .prepare(
        "INSERT INTO payeeAiGroups (userId, name, \"group\", confidence, model, createdAt) VALUES ('alice', 'NEGATIVE', NULL, 0.3, 'gemini-decision-2/owner-examples-v2', 1)",
      )
      .run();
    expect(await revision("alice")).toBe(before);

    await db
      .prepare(
        "INSERT INTO payeeAiGroups (userId, name, \"group\", confidence, model, createdAt) VALUES ('alice', 'POSITIVE', 'food', 0.9, 'gemini-decision-2/owner-examples-v2', 1)",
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

    test("asks Gemini Decisions with the Owner's examples and reports source gemini plus confidence", async () => {
      await db
        .prepare(
          "INSERT INTO payees (userId, name, \"group\", ownerConfirmed) VALUES ('alice', 'KLINIK BUDI', 'health', 1)",
        )
        .run();
      respond = answerAll("food", 0.92);
      const out = await resolveGroupSuggestion(env(), "alice", "Bakmi GM Plaza", known, {
        amountMinor: 4500000,
        currency: "IDR",
      });
      expect(out).toEqual({
        payeeKey: "BAKMI GM PLAZA",
        groupId: "food",
        source: "gemini",
        confidence: 0.92,
      });
      expect(requests()[0].input).toContain("KLINIK BUDI -> health");
      expect(requests()[0].questions.p_0.instructions).toContain("BAKMI GM PLAZA (Rp 45.000)");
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

    test("a low-confidence answer, people answer, outage or missing key gives no suggestion", async () => {
      const none = { payeeKey: "BAKMI GM PLAZA", groupId: null, source: "none", confidence: null };
      respond = answerAll("food", 0.59);
      expect(await resolveGroupSuggestion(env(), "alice", "Bakmi GM Plaza", payees)).toEqual(none);
      respond = answerAll("people", 0.96);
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
