// The Worker in workerd: its cron and queue handlers over a real D1, with Google, Frankfurter
// and Gemini served by this test. Also what one job costs against the free plan.
import type { D1Database } from "@cloudflare/workers-types";
import { build } from "esbuild";
import { Effect } from "effect";
import { Miniflare, Response as Reply, type Request as Incoming } from "miniflare";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { makeStore, type Edit } from "./core/commit.ts";
import { row } from "./core/fixtures.ts";
import { CurrentOwner } from "./core/services.ts";
import { fakeGoogle, passed, type FakeMail } from "./ingest/fake-google.ts";
import { seal, tokensContext } from "./ingest/gmail.ts";
import { makeD1 } from "./store/d1/adapter.ts";
import { applyMigrations, clearTables } from "./store/d1/harness.ts";

/** The free plan allows 50 D1 statements and 50 subrequests to an invocation. */
const free = 50;
/** What a job may spend, so a change that costs a few more statements still fits. */
const budget = 40;

const mailbox = "kotak@contoh.test";
const key = Buffer.alloc(32, 7).toString("base64url");

/**
 * The Worker with a meter on D1 and the queue. `rivals` are commits that take the next change
 * number just before a job appends, which is what an Owner editing meanwhile does.
 */
const metered = `
import worker from "./worker.ts";
const meter = { statements: 0, sends: [] };
let rivals = 0;
const statement = (real, sql) => ({
  real, sql,
  bind: (...values) => statement(real.bind(...values), sql),
  all: () => (meter.statements++, real.all()),
  first: (...names) => (meter.statements++, real.first(...names)),
  run: () => (meter.statements++, real.run()),
});
const counted = (env) => ({
  ...env,
  DB: {
    prepare: (sql) => statement(env.DB.prepare(sql), sql),
    batch: async (list) => {
      if (rivals > 0 && list[0].sql.trimStart().startsWith("INSERT INTO changes ")) {
        rivals--;
        await env.DB.prepare(
          "INSERT INTO changes (ownerId, seq, actor, at) SELECT ownerId, MAX(seq) + 1, '{\\"kind\\":\\"owner\\"}', 0 FROM changes GROUP BY ownerId",
        ).run();
      }
      meter.statements += list.length;
      return env.DB.batch(list.map((entry) => entry.real));
    },
  },
  JOBS: {
    send: (body) => (meter.sends.push(body), env.JOBS.send(body)),
    sendBatch: (messages) => (meter.sends.push(...messages.map((m) => m.body)), env.JOBS.sendBatch(messages)),
  },
});
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/meter") {
      const taken = { ...meter, sends: [...meter.sends] };
      meter.statements = 0;
      meter.sends.length = 0;
      rivals = Number(url.searchParams.get("rivals") ?? 0);
      return Response.json(taken);
    }
    return worker.fetch(request, env, ctx);
  },
  scheduled: (event, env, ctx) => worker.scheduled(event, counted(env), ctx),
  queue: (batch, env, ctx) => worker.queue(batch, counted(env), ctx),
};
`;

let script: string;
beforeAll(async () => {
  const bundle = await build({
    stdin: {
      contents: metered,
      resolveDir: fileURLToPath(new URL(".", import.meta.url)),
      loader: "js",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    conditions: ["workerd", "worker", "browser"],
    minify: true,
  });
  script = bundle.outputFiles[0]!.text;
});

const google = fakeGoogle(mailbox);
let outbound = 0;
/** What Gemini answers for the mail whose text holds each key. */
const answers = new Map<string, ReadonlyArray<object>>();
let geminiDown = false;

async function serve(request: Incoming) {
  outbound++;
  const url = new URL(request.url);
  if (url.hostname === "api.frankfurter.dev") {
    const [, , date] = url.pathname.split("/");
    return Reply.json({ base: url.searchParams.get("base"), date, rates: { IDR: 16_000 } });
  }
  const response = google.answer(url, {
    headers: Object.fromEntries(request.headers),
    body: await request.text(),
  });
  return new Reply(await response.text(), { status: response.status });
}

async function gemini(request: Incoming) {
  outbound++;
  const body = await request.text();
  // Gemini fails on a mail that says RUSAK, whatever else it can do.
  if (geminiDown || body.includes("RUSAK"))
    return Reply.json({ error: { status: "INTERNAL" } }, { status: 500 });
  const items = [...answers].find(([mark]) => body.includes(mark))?.[1] ?? [];
  return Reply.json({
    candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({ items }) }] } }],
  });
}

const open = (consumers: boolean) =>
  new Miniflare({
    name: "fud-v2",
    modules: true,
    script,
    compatibilityDate: "2026-07-30",
    d1Databases: ["DB"],
    queueProducers: { JOBS: "fud-v2-jobs" },
    ...(consumers
      ? { queueConsumers: { "fud-v2-jobs": { maxBatchSize: 1, maxBatchTimeout: 0 } } }
      : {}),
    bindings: {
      GEMINI_API_KEY: "key",
      GMAIL_CLIENT_ID: "client",
      GMAIL_CLIENT_SECRET: "secret",
      TOKEN_ENCRYPTION_KEY: key,
    },
    serviceBindings: { GEMINI_EGRESS: gemini as never },
    outboundService: serve as never,
  });

const owner = "alice";
const connection = "c1";
const noon = Math.floor(Date.now() / 1000) * 1000 - 3 * 3_600_000;

const html = (lines: ReadonlyArray<string>) =>
  `<html><head><style>td{padding:2px}</style></head><body><table>${lines
    .map((line) => `<tr><td>${line.replace(": ", "</td><td>")}</td></tr>`)
    .join("")}</table></body></html>`;

function deliver(id: string, lines: ReadonlyArray<string>, age = 0, extra: Partial<FakeMail> = {}) {
  google.mails.set(id, {
    id,
    from: "Bank Rekaan <alerts@bank.test>",
    subject: "Bukti transaksi",
    receivedAt: noon - age,
    labels: ["INBOX"],
    authentication: [passed("bank.test")],
    size: 4_000,
    text: "",
    html: html([...lines, `Kode: KODE-${id}`]),
    ...extra,
  });
}

const item = (over: object) => ({
  amountText: "IDR 25,000.00",
  direction: "out",
  parties: [{ text: "Toko Rekaan", role: "payee" }],
  bankTransfer: false,
  categorySure: false,
  ...over,
});

async function prepare(db: D1Database, senders = [{ kind: "domain", domain: "bank.test" }]) {
  await clearTables(db);
  google.mails.clear();
  google.state.revoked.clear();
  answers.clear();
  geminiDown = false;
  const tokens = { accessToken: "", refreshToken: "refresh", expiresAt: 0 };
  await db
    .prepare(
      `INSERT INTO gmailConnections
         (ownerId, id, emailAddress, days, consentFrom, tokens, syncedThrough)
       VALUES (?1, ?2, ?3, 30, ?4, ?5, ?4)`,
    )
    .bind(
      owner,
      connection,
      mailbox,
      noon - 30 * 86_400_000,
      await seal(key, JSON.stringify(tokens), tokensContext(owner, connection)),
    )
    .run();
  await commit(db, [{ op: "set", entity: "settings", set: { senders: senders as never } }]);
}

const commit = (db: D1Database, edits: ReadonlyArray<Edit>) =>
  Effect.runPromise(
    makeStore(makeD1(db))
      .commit({ kind: "owner" }, edits)
      .pipe(Effect.provideService(CurrentOwner, { id: owner })),
  );

const all = async (db: D1Database, sql: string) =>
  (await db.prepare(sql).all<Record<string, unknown>>()).results;

const connectionRow = async (db: D1Database) =>
  (await all(db, "SELECT * FROM gmailConnections"))[0]!;

describe("worker", () => {
  let runtime: Miniflare;
  let db: D1Database;
  beforeAll(async () => {
    runtime = open(true);
    db = (await runtime.getD1Database("DB")) as unknown as D1Database;
    await applyMigrations(db);
  });
  afterAll(() => runtime.dispose());

  test("answers 404 to HTTP", async () => {
    expect((await runtime.dispatchFetch("http://fud.test/")).status).toBe(404);
  });

  test("cron queues the mailbox, and the queue reads it to the end", async () => {
    await prepare(db);
    answers.set("KODE-m1", [item({ amountText: "IDR 33,000.00" })]);
    deliver("m1", ["Total: IDR 33,000.00", "Penerima: Toko Rekaan"], 60_000);
    deliver("m2", ["Berita: promo"], 120_000);
    deliver("m3", ["Total: IDR 1.000"], 180_000, { from: "x@stranger.test" });
    await (await runtime.getWorker()).scheduled({ scheduledTime: new Date(noon) });
    await expect
      .poll(async () => (await connectionRow(db))["lastImportedAt"], { timeout: 20_000 })
      .not.toBeNull();

    const sources = await all(db, "SELECT messageId FROM sources ORDER BY messageId");
    expect(sources.map(({ messageId }) => messageId)).toEqual(["m1", "m2"]);
    expect(await all(db, "SELECT amount, counterparty, status FROM transactions")).toEqual([
      { amount: 3_300_000, counterparty: "Toko Rekaan", status: "posted" },
    ]);
    expect(await connectionRow(db)).toMatchObject({ runId: null, lastError: null, tries: 0 });
  }, 30_000);
});

type Meter = { statements: number; sends: unknown[] };

describe("what one job costs", () => {
  let runtime: Miniflare;
  let db: D1Database;
  const costs: string[] = [];
  beforeAll(async () => {
    // No consumer: the test runs each job itself.
    runtime = open(false);
    db = (await runtime.getD1Database("DB")) as unknown as D1Database;
    await applyMigrations(db);
  });
  afterAll(async () => {
    console.log(costs.join("\n"));
    await runtime.dispose();
  });
  beforeEach(() => prepare(db));

  const meter = async (rivals = 0) =>
    (await (await runtime.dispatchFetch(`http://fud.test/meter?rivals=${rivals}`)).json()) as Meter;

  let sent = 0;
  async function job(body: object, name: string, rivals = 0, limit = budget) {
    await meter(rivals);
    outbound = 0;
    const worker = await runtime.getWorker();
    const result = await worker.queue("fud-v2-jobs", [
      { id: String(++sent), timestamp: new Date(), attempts: 1, body },
    ]);
    expect(result.outcome).toBe("ok");
    const { statements, sends } = await meter();
    const subrequests = outbound + sends.length;
    costs.push(`${name}: ${statements} statements, ${subrequests} subrequests`);
    expect(statements, `${name}: statements`).toBeLessThanOrEqual(limit);
    expect(subrequests, `${name}: subrequests`).toBeLessThanOrEqual(budget);
    return { statements, sends };
  }
  const mail = { kind: "mail", ownerId: owner, connectionId: connection };
  const idle = () => db.prepare("UPDATE gmailConnections SET retryAt = 0").run();

  /** Two foreign items: one joins a row, one starts a row with a payee, category and account. */
  async function worst() {
    await commit(db, [
      { op: "create", entity: "category", row: { id: "food", label: "Makan", kind: "spending", taxKind: null, inRepeatingPayments: false, archivedAt: null } },
      { op: "create", entity: "account", row: { id: "a", institutionText: "Bank Rekaan", last4: "1234", label: "Utama", archivedAt: null } },
      {
        op: "create",
        entity: "source",
        row: {
          id: "s0",
          source: { kind: "gmail", mailbox, messageId: "m0", from: "a@other.test", subject: "Struk", receivedAt: noon },
          extraction: null,
          createdAt: 0,
        },
      },
      {
        op: "create",
        entity: "transaction",
        row: row({ id: "t0", sourceId: "s0", occurredAt: noon - 60_000, counterparty: "REKAAN", payeeKey: "REKAAN", reference: "INV-000009", money: { amount: 16_000_000 as never, currency: "IDR" } }),
      },
    ]);
    answers.set("KODE-m1", [
      item({ parties: [{ text: "Rekaan", role: "payee" }], amountText: "USD 10.00", statedIdrText: "Rp 160.000", referenceText: "INV-000009" }),
      item({ parties: [{ text: "Khayalan", role: "payee" }], amountText: "EUR 5.00", accountText: "****1234", referenceText: "INV-000001", suggestedCategoryId: "food", categorySure: true }),
      item({ parties: [{ text: "Dongeng", role: "payee" }], amountText: "SGD 7.00" }),
    ]);
    deliver("m1", [
      "Total: USD 10.00", "Rupiah: Rp 160.000", "Ref: INV-000009", "Penerima: Rekaan",
      "Total: EUR 5.00", "Kartu: ****1234", "Ref: INV-000001", "Penerima: Khayalan",
      "Total: SGD 7.00", "Penerima: Dongeng",
    ]);
  }

  test("a new run, a token refresh and the costliest email, with one commit beaten", async () => {
    await worst();
    const { sends } = await job(mail, "costliest email, one conflict", 1);
    expect(sends).toEqual([mail]);
    const rows = await all(db, "SELECT counterparty, status, alsoSourceIds FROM transactions ORDER BY counterparty");
    expect(rows.map(({ counterparty, status }) => [counterparty, status])).toEqual([
      // One mail asks for one rate. Cron prices this row.
      ["Dongeng", "pending"],
      ["Khayalan", "posted"],
      ["REKAAN", "posted"],
    ]);
    expect(JSON.parse(rows[2]!["alsoSourceIds"] as string)).toHaveLength(1);
  });

  // Each plan costs ten statements, so the third goes past the budget. It needs two edits to
  // land inside one job, each between a load and its append.
  test("the same with every commit beaten twice, as many plans as the design allows", async () => {
    await worst();
    await job(mail, "costliest email, two conflicts", 2, free);
    expect(await all(db, "SELECT 1 FROM sources")).toHaveLength(2);
  });

  const skips = () => all(db, "SELECT messageId, reason, tries FROM mailSkips");
  const sixTries = async () => {
    for (let tried = 0; tried < 6; tried++) {
      await job(mail, `try ${tried + 1}`);
      await idle();
    }
  };

  test("the sixth try sets the email aside, and a later run reads it", async () => {
    deliver("m1", ["Total: IDR 1.000"]);
    geminiDown = true;
    await sixTries();
    expect(await skips()).toEqual([{ messageId: "m1", reason: "model", tries: 0 }]);
    expect(await all(db, "SELECT 1 FROM sources")).toHaveLength(0);

    geminiDown = false;
    await db.prepare("UPDATE mailSkips SET nextTryAt = 0").run();
    await job(mail, "a later try, read");
    expect(await all(db, "SELECT 1 FROM sources")).toHaveLength(1);
    expect(await skips()).toEqual([]);
  });

  test("a job after six that died sets the email aside untried", async () => {
    deliver("m1", ["Total: IDR 1.000"]);
    await db.prepare("UPDATE gmailConnections SET currentId = 'm1', tries = 6").run();
    await job(mail, "after a killed sixth try");
    expect(await skips()).toEqual([{ messageId: "m1", reason: "killed", tries: 0 }]);
  });

  /** The costliest email again, as a later try: the walk passes it and finds its turn. */
  test("the costliest email on a later try, with one commit beaten", async () => {
    await worst();
    await db
      .prepare(
        `INSERT INTO mailSkips (ownerId, connectionId, messageId, reason, nextTryAt, at)
         VALUES (?1, ?2, 'm1', 'model', 0, 0)`,
      )
      .bind(owner, connection)
      .run();
    await job(mail, "costliest email on a later try, one conflict", 1);
    expect(await all(db, "SELECT 1 FROM sources")).toHaveLength(2);
    expect(await skips()).toEqual([]);
  });

  test("turning a page, refusing a mail, an all-known page and finishing", async () => {
    google.state.pageSize = 1;
    deliver("m1", ["Berita"], 0);
    deliver("m2", ["Berita"], 60_000, { authentication: [] });
    let sends: unknown[] = [mail];
    for (let step = 0; sends.length && step < 20; step++)
      sends = (await job(mail, `walk step ${step}`)).sends;
    expect(await connectionRow(db)).toMatchObject({ runId: null });
    expect(await all(db, "SELECT 1 FROM sources")).toHaveLength(1);
    google.state.pageSize = 100;
  });

  test("cron, and the job that prices waiting rows", async () => {
    await commit(db, [
      { op: "create", entity: "source", row: { id: "s0", source: { kind: "manual", actor: { kind: "owner" } }, extraction: null, createdAt: 0 } },
      ...["USD", "EUR", "SGD", "JPY", "AUD", "GBP", "MYR"].map(
        (currency): Edit => ({
          op: "create",
          entity: "transaction",
          row: row({ id: currency, sourceId: "s0", status: "pending", pendingReason: "fx", occurredAt: noon, money: { amount: 100 as never, currency } }),
        }),
      ),
    ]);
    await meter();
    outbound = 0;
    const hour = Math.floor(noon / 3_600_000) * 3_600_000;
    await (await runtime.getWorker()).scheduled({ scheduledTime: new Date(hour) });
    const cron = await meter();
    costs.push(`cron: ${cron.statements} statements, ${outbound + cron.sends.length} subrequests`);
    expect(cron.sends).toEqual([mail, { kind: "fx", ownerId: owner }]);

    await job({ kind: "fx", ownerId: owner }, "fx job, five rates asked");
    expect(await all(db, "SELECT 1 FROM transactions WHERE status = 'posted'")).toHaveLength(5);
  });

  test("the job that prices waiting rows, past many currencies nobody quotes", async () => {
    const unserved = ["VND", "TWD", "SAR", "QAR", "AED", "EGP", "PKR", "LKR", "NPR", "BDT", "KES", "NGN", "MAD", "UGX", "UAH", "RUB", "COP", "CLP", "PEN", "LAK"];
    await commit(db, [
      { op: "create", entity: "source", row: { id: "s0", source: { kind: "manual", actor: { kind: "owner" } }, extraction: null, createdAt: 0 } },
      ...[...unserved, "USD", "EUR", "SGD", "JPY", "AUD"].map(
        (currency): Edit => ({
          op: "create",
          entity: "transaction",
          row: row({ id: currency, sourceId: "s0", status: "pending", pendingReason: "fx", occurredAt: noon, money: { amount: 100 as never, currency } }),
        }),
      ),
    ]);
    await db.batch(
      unserved.map((currency) =>
        db.prepare("INSERT INTO unservedCurrencies (currency, at) VALUES (?1, ?2)").bind(currency, Date.now()),
      ),
    );
    await job({ kind: "fx", ownerId: owner }, "fx job, past currencies nobody quotes");
  });

  test("a message that is no job is dropped", async () => {
    await job({ kind: "mail", ownerId: 7 }, "not a job");
  });
});
