// @vitest-environment node
import { applyMigrations } from "../scripts/local-schema.mjs";
import { bcaLayouts } from "./fixtures/bca-layouts";
import { createECDH, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import webpush from "web-push";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { Transaction } from "../domain/model";
import { payeeKey } from "../domain/payee";
import { jakartaDate, monthStart, shiftMonth } from "../domain/spendingRules";
import { Ledger } from "../worker/ledger";
import type { Env } from "../worker/env";
import { deliverAlert } from "../worker/push";
import { appleFixtures } from "./fixtures/apple";
import { bcaQrisEmail, bcaQrisTransaction } from "./fixtures/bca";
import { grabFixtures } from "./fixtures/grab";
import { klikbcaPurchaseEmail, klikbcaPurchaseTransaction } from "./fixtures/klikbca";

let runtime: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
const sent: { url: string; headers: Headers; body: ArrayBuffer }[] = [];
const vapid = webpush.generateVAPIDKeys();
const device = createECDH("prime256v1");
device.generateKeys();
const subscription = {
  endpoint: "https://push.example.com/201",
  p256dh: device.getPublicKey().toString("base64url"),
  auth: randomBytes(16).toString("base64url"),
};

beforeAll(async () => {
  const bundle = await build({
    stdin: {
      contents: `import { maybeAlert, deliverAlert, resumeAlerts } from './worker/push';
        export default {
          async fetch(request, env) {
            const url = new URL(request.url);
            const userId = url.searchParams.get('user') || 'alice';
            if (url.pathname === '/maybe') await maybeAlert(env, userId);
            else if (url.pathname === '/maybe-no-vapid') await maybeAlert({ ...env, VAPID_PRIVATE_KEY: undefined }, userId);
            else if (url.pathname === '/deliver') await deliverAlert(env, userId, url.searchParams.get('month'));
            else if (url.pathname === '/resume') await resumeAlerts(env);
            return new Response('ok');
          },
          async queue(batch) {
            for (const message of batch.messages) {
              await fetch('https://queue.example.com/' + message.body.userId + '/' + message.body.month);
            }
          }
        };`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    banner: {
      js: 'import { createRequire } from "node:module"; const require = createRequire("/");',
    },
    external: ["node:*", "crypto", "https", "http", "url", "stream", "buffer", "util"],
  });
  runtime = new Miniflare({
    modules: true,
    script: bundle.outputFiles[0].text,
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    queueProducers: { JOBS: "alerts" },
    queueConsumers: { alerts: { maxBatchSize: 1, maxBatchTimeout: 0 } },
    bindings: {
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
      VAPID_SUBJECT: "mailto:fictional@example.com",
    },
    outboundService: async (request: Request) => {
      sent.push({
        url: request.url,
        headers: new Headers(request.headers),
        body: await request.arrayBuffer(),
      });
      const status = request.url.startsWith("https://push.example.com/")
        ? Number(new URL(request.url).pathname.slice(1))
        : 200;
      return new Response(null, { status });
    },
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
      "groupChangeBatches",
      "mcpGrants",
      "ownerGroupVersions",
      "transactions",
      "grabReceipts",
      "inboundEmails",
      "payees",
      "ownerPreferences",
      "ownerSpendingRules",
      "repeatingPaymentEnds",
      "pushSubscriptions",
      "monthAlerts",
      "gmailConnections",
    ].map((table) => db.prepare(`DELETE FROM ${table}`)),
  );
  sent.length = 0;
  await Promise.all([connect("alice"), connect("bob")]);
});

async function connect(
  userId: string,
  id = `${userId}-connection`,
  mailbox = `${userId}@gmail.example.com`,
) {
  await db
    .prepare(
      "INSERT INTO gmailConnections (userId, id, emailAddress, sources, days, consentFrom, tokens, syncedThrough) VALUES (?, ?, ?, '[\"bca\"]', 365, 0, 'fixture-not-a-token', 0) ON CONFLICT (userId) DO UPDATE SET id = excluded.id, emailAddress = excluded.emailAddress",
    )
    .bind(userId, id, mailbox)
    .run();
}

type SeedTransaction = Pick<Transaction, "counterparty" | "amountMinor" | "occurredAt"> &
  Partial<Pick<Transaction, "direction" | "currency">>;
const transaction = (
  counterparty: string,
  amountMinor: number,
  date: string,
  fields: Partial<SeedTransaction> = {},
): SeedTransaction => ({ counterparty, amountMinor, occurredAt: Date.parse(date), ...fields });
async function seed(userId: string, rows: SeedTransaction[]) {
  const emailId = crypto.randomUUID();
  await db.batch([
    db
      .prepare(
        "INSERT INTO inboundEmails (userId, _id, _creationTime, mailbox, gmailMessageId, \"from\", subject, receivedAt, parse) VALUES (?, ?, 0, ?, ?, 'bca@bca.co.id', 'Internet Transaction Journal', 0, '{\"status\":\"unrecognized\"}')",
      )
      .bind(userId, emailId, `${userId}@gmail.example.com`, emailId),
    ...rows.map((row) =>
      db
        .prepare(
          "INSERT INTO transactions (userId, _id, _creationTime, emailId, amountMinor, currency, direction, counterparty, payeeKey, occurredAt, parserId) VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, 'fixture')",
        )
        .bind(
          userId,
          crypto.randomUUID(),
          emailId,
          row.amountMinor,
          row.currency ?? "IDR",
          row.direction ?? "debit",
          row.counterparty,
          payeeKey(row.counterparty),
          row.occurredAt,
        ),
    ),
  ]);
}

async function push(path: string, user = "alice", month = "") {
  const response = await runtime.dispatchFetch(
    `https://fixture.example.com/${path}?user=${user}&month=${month}`,
  );
  expect(response.status).toBe(200);
}

test("concurrent Gmail duplicates and reference copies cannot create orphan rows or cross users", async () => {
  const alice = new Ledger(db, "alice");
  const bob = new Ledger(db, "bob");
  const fixture = appleFixtures[0];
  const attempts = Array.from({ length: 12 }, (_, index) => ({
    ...fixture.email,
    gmailMessageId: index < 6 ? "same-gmail-id" : `copy-${index}`,
  }));
  const results = await Promise.all(
    attempts.map((email) => alice.receive(email, "alice-connection")),
  );
  expect(results.filter(({ inserted }) => inserted)).toHaveLength(7);
  expect(results.filter(({ newTransaction }) => newTransaction)).toHaveLength(1);
  expect(await bob.receive(attempts[0], "bob-connection")).toEqual({
    inserted: true,
    newTransaction: true,
  });
  const aliceEmails = await alice.recentEmails();
  expect(await alice.isParsed("same-gmail-id", "alice@gmail.example.com")).toBe(true);
  expect(await alice.isParsed("same-gmail-id", "bob@gmail.example.com")).toBe(false);
  expect(await bob.isParsed("copy-11", "alice@gmail.example.com")).toBe(false);
  const alicePayee = await alice.payee(payeeKey(fixture.transaction.counterparty), "2026-10-09");
  expect(alicePayee.transactions).toHaveLength(1);
  expect(alicePayee.transactions[0]).toMatchObject(fixture.transaction);
  expect(aliceEmails).toHaveLength(7);
  for (const email of aliceEmails) {
    expect(email.parse).toEqual({
      status: "parsed",
      transactionId: alicePayee.transactions[0]._id,
    });
    expect(email).not.toHaveProperty("mailbox");
    expect(email).not.toHaveProperty("userId");
    expect(email).not.toHaveProperty("html");
    expect(email).not.toHaveProperty("text");
  }
  expect(alicePayee.transactions[0]).not.toHaveProperty("payeeKey");
  expect(alicePayee.transactions[0]).not.toHaveProperty("userId");
  expect(await db.prepare("SELECT COUNT(*) AS count FROM transactions").first("count")).toBe(2);
  const before = await alice.recentEmails();
  expect(await alice.receive({ ...attempts[0], html: "broken" }, "alice-connection")).toEqual({
    inserted: false,
    newTransaction: false,
  });
  expect(await alice.recentEmails()).toEqual(before);
  const tables = await db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all<{ name: string }>();
  expect(tables.results.map(({ name }) => name)).not.toContain("emailBodies");
  const fields = await db.prepare("PRAGMA table_info(inboundEmails)").all<{ name: string }>();
  expect(fields.results.map(({ name }) => name)).not.toContain("text");
  expect(fields.results.map(({ name }) => name)).not.toContain("html");
});

test("disconnect and mailbox changes stop stale ingestion while failed metadata can retry without bodies", async () => {
  const ledger = new Ledger(db, "alice");
  const today = jakartaDate(bcaQrisEmail.receivedAt);
  const receiptCounts = () => ledger.dashboard(today.slice(0, 7), today);
  const broken = { ...bcaQrisEmail, html: bcaQrisEmail.html.replace("Successful", "Pending") };
  expect(await ledger.receive(broken, "alice-connection")).toEqual({
    inserted: true,
    newTransaction: false,
  });
  expect(await ledger.isParsed(bcaQrisEmail.gmailMessageId, "alice@gmail.example.com")).toBe(false);
  expect((await ledger.recentEmails())[0].parse).toEqual({ status: "unrecognized" });
  expect(await receiptCounts()).toMatchObject({ unreadReceipts: 0, failedToday: 0 });
  await ledger.receive(
    {
      ...bcaQrisEmail,
      html: bcaQrisEmail.html.replace("03 Sep 2025 08:09:10", "private-body-marker"),
    },
    "alice-connection",
  );
  expect((await ledger.recentEmails())[0].parse).toEqual({
    status: "failed",
    reason: "Receipt could not be parsed.",
  });
  expect(await receiptCounts()).toMatchObject({ unreadReceipts: 1, failedToday: 1 });
  const tomorrow = jakartaDate(bcaQrisEmail.receivedAt + 86400000);
  expect(await ledger.dashboard(tomorrow.slice(0, 7), tomorrow)).toMatchObject({
    unreadReceipts: 1,
    failedToday: 0,
  });
  expect(await ledger.receive(bcaQrisEmail, "alice-connection")).toEqual({
    inserted: false,
    newTransaction: true,
  });
  expect(
    (await ledger.payee(payeeKey(bcaQrisTransaction.counterparty), "2026-10-09")).transactions[0],
  ).toMatchObject(bcaQrisTransaction);
  expect(await receiptCounts()).toMatchObject({ unreadReceipts: 0, failedToday: 0 });
  await connect("alice", "next-connection", "another@gmail.example.com");
  expect(await ledger.receive(klikbcaPurchaseEmail, "alice-connection")).toEqual({
    inserted: false,
    newTransaction: false,
  });
  expect(await ledger.receive(bcaQrisEmail, "next-connection")).toEqual({
    inserted: true,
    newTransaction: true,
  });
  expect(await ledger.receive(klikbcaPurchaseEmail, "next-connection")).toEqual({
    inserted: true,
    newTransaction: true,
  });
  expect(
    (await ledger.payee(payeeKey(klikbcaPurchaseTransaction.counterparty), "2026-10-09"))
      .transactions[0],
  ).toMatchObject(klikbcaPurchaseTransaction);
  await db.prepare("DELETE FROM gmailConnections WHERE userId = ?").bind("alice").run();
  expect(
    await ledger.receive(
      { ...bcaQrisEmail, gmailMessageId: "after-disconnect" },
      "next-connection",
    ),
  ).toEqual({ inserted: false, newTransaction: false });
  expect(await ledger.recentEmails()).toHaveLength(3);
  expect((await ledger.dashboard("2026-10", "2026-10-09")).latestEmailAt).toBe(
    klikbcaPurchaseEmail.receivedAt,
  );

  await connect("alice", "live-connection");
  const retry = { ...klikbcaPurchaseEmail, gmailMessageId: "in-flight" };
  await ledger.receive({ ...retry, html: "" }, "live-connection");
  const beforeDisconnect = await ledger.recentEmails();
  // Disconnect after receive's read, before its atomic write batch reaches D1.
  const pausedDb = new Proxy(db, {
    get(target, property) {
      if (property === "batch") {
        return async (statements: Parameters<typeof db.batch>[0]) => {
          await db.prepare("DELETE FROM gmailConnections WHERE userId = ?").bind("alice").run();
          return db.batch(statements);
        };
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  expect(await new Ledger(pausedDb, "alice").receive(retry, "live-connection")).toEqual({
    inserted: false,
    newTransaction: false,
  });
  expect(await ledger.recentEmails()).toEqual(beforeDisconnect);
});

test("month, trends, payee, Groups and repeating ends keep Jakarta cutoffs and private history", async () => {
  const ledger = new Ledger(db, "alice");
  const other = new Ledger(db, "bob");
  await seed("alice", [
    transaction("Old shop", 99, "2024-01-01T00:00:00+07:00"),
    ...["04", "05", "06", "07", "08", "09"].flatMap((month, index) => [
      transaction("Fictional cafe", (index + 1) * 100, `2026-${month}-09T23:59:59.999+07:00`),
      transaction("Fictional rent", 1000, `2026-${month}-01T00:00:00+07:00`),
    ]),
    transaction("Fictional cafe", 700, "2026-10-09T23:59:59.999+07:00"),
    transaction("Fictional cafe", 9999, "2026-10-10T00:00:00+07:00"),
    transaction("Fictional cafe", 50, "2026-10-09T12:00:00+07:00", { direction: "credit" }),
    transaction("Fictional foreign", 10000, "2026-10-09T12:00:00+07:00", { currency: "USD" }),
    transaction("Fictional account", 10000, "2026-10-09T12:00:00+07:00"),
    transaction("Fictional rent", 1000, "2026-10-01T00:00:00+07:00"),
    transaction("Lantern Cafe", 75, "2026-10-08T12:00:00+07:00"),
  ]);
  await seed("bob", [transaction("Fictional cafe", 999999, "2026-10-09T12:00:00+07:00")]);
  await ledger.setPayeeGroup({ counterparty: " fictional   cafe ", group: "food" });
  await ledger.setPayeeGroup({ counterparty: "Fictional rent", group: "rent" });
  await ledger.setPayeeGroup({ counterparty: "Fictional account", group: "own" });
  await other.setPayeeGroup({ counterparty: "Fictional cafe", group: "shopping" });
  const month = await ledger.month({ month: "2026-10", throughDay: 9 });
  expect(month.earliestMonth).toBe("2024-01");
  expect(month.spentMinor).toBe(1725);
  expect(month.usualSpentMinor).toBe(1350);
  expect(month.against).toContainEqual({ group: "food", amountMinor: 725, usualMinor: 350 });
  expect(await ledger.payee("LANTERN CAFE", "2026-10-09")).toMatchObject({
    group: null,
    automaticGroup: "food",
  });
  expect(month.suggestions).toEqual([]);
  expect(month.repeating).toContainEqual(
    expect.objectContaining({ name: "FICTIONAL RENT", amountMinor: 1000 }),
  );
  const trends = await ledger.trends("2026-10-09");
  expect(month.against).toEqual(
    trends.groups.map(({ group, amountMinor, usualMinor }) => ({ group, amountMinor, usualMinor })),
  );
  expect(trends.months.at(-1)?.spentMinor).toBe(month.spentMinor);
  const payee = await ledger.payee("FICTIONAL CAFE", "2026-10-09");
  expect(payee.count).toBe(9);
  expect(payee.group).toBe("food");
  expect(payee.months.at(-1)?.amountMinor).toBe(650);
  expect((await other.payee("FICTIONAL CAFE", "2026-10-09")).group).toBe("shopping");
  await ledger.endRepeatingPayment({
    counterparty: "Fictional rent",
    currency: "IDR",
    lastPaidAt: Date.parse("2026-10-01T00:00:00+07:00"),
  });
  await ledger.endRepeatingPayment({
    counterparty: "Fictional rent",
    currency: "IDR",
    lastPaidAt: Date.parse("2026-09-01T00:00:00+07:00"),
  });
  expect((await ledger.month({ month: "2026-10", throughDay: 9 })).repeating).toEqual([]);
  await ledger.setPayeeGroup({ counterparty: "Fictional cafe", group: null });
  expect((await ledger.payee("FICTIONAL CAFE", "2026-10-09")).group).toBeNull();
  expect((await other.payee("FICTIONAL CAFE", "2026-10-09")).group).toBe("shopping");
  // Sequential local D1 queries run past Vitest's 5s default on shared build machines.
}, 30_000);

test("concurrent Grab retries and long histories fit D1's query budget without sharing trip labels", async () => {
  const ledger = new Ledger(db, "alice");
  const fixture = grabFixtures[0];
  await Promise.all(
    Array.from({ length: 5 }, () => ledger.receive(fixture.email, "alice-connection")),
  );
  expect(
    await db
      .prepare("SELECT COUNT(*) AS count FROM grabReceipts WHERE userId = ?")
      .bind("alice")
      .first("count"),
  ).toBe(1);
  expect(await ledger.isParsed(fixture.email.gmailMessageId, "alice@gmail.example.com")).toBe(true);
  const rows = [
    transaction(
      `GRAB* ${fixture.receipt.bookingCode}`,
      fixture.receipt.amountMinor,
      "2026-10-02T00:00:00+07:00",
    ),
  ];
  await seed("alice", rows);
  await seed("bob", rows);
  const result = await ledger.month({ month: "2026-10" });
  expect(result.transactions[0].trip).toEqual({
    kind: fixture.receipt.kind,
    from: fixture.receipt.from,
    to: fixture.receipt.to,
  });
  expect(
    (await new Ledger(db, "bob").month({ month: "2026-10" })).transactions[0],
  ).not.toHaveProperty("trip");
  const history = Array.from({ length: 60 }, (_, index) => ({
    code: `A-FICTHISTORY${index}`,
    emailId: `grab-history-${index}`,
  }));
  for (const { code, emailId } of history) {
    await ledger.receive(
      {
        ...fixture.email,
        gmailMessageId: emailId,
        html: fixture.email.html!.replaceAll(fixture.receipt.bookingCode, code),
      },
      "alice-connection",
    );
  }
  await seed(
    "alice",
    history.map(({ code }) =>
      transaction(`GRAB* ${code}`, fixture.receipt.amountMinor, "2026-10-03T00:00:00+07:00"),
    ),
  );
  let queries = 0;
  const limited = new Proxy(db, {
    get(target, property) {
      if (property === "prepare")
        return (sql: string) => {
          if (++queries > 50) throw new Error("D1 free per-invocation query budget exceeded.");
          return target.prepare(sql);
        };
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const payee = await new Ledger(limited, "alice").payee("GRAB", "2026-10-24");
  expect(payee.count).toBe(61);
  expect(payee.transactions.every(({ trip }) => trip?.from === fixture.receipt.from)).toBe(true);
  // 65 sequential local D1 imports run past Vitest's 5s default on shared build machines.
}, 30_000);

test("the ownership migration revokes ambiguous endpoints without deleting either Owner's other devices", async () => {
  await db.prepare("DROP INDEX pushSubscriptions_endpoint").run();
  await db.batch([
    db.prepare(
      "INSERT INTO pushSubscriptions VALUES ('alice', 'https://push.example.com/shared', 'key', 'auth')",
    ),
    db.prepare(
      "INSERT INTO pushSubscriptions VALUES ('bob', 'https://push.example.com/shared', 'key', 'auth')",
    ),
    db.prepare(
      "INSERT INTO pushSubscriptions VALUES ('alice', 'https://push.example.com/alice', 'key', 'auth')",
    ),
    db.prepare(
      "INSERT INTO pushSubscriptions VALUES ('bob', 'https://push.example.com/bob', 'key', 'auth')",
    ),
  ]);
  const migration = await readFile(
    new URL("../migrations/0003_push_ownership.sql", import.meta.url),
    "utf8",
  );
  await db.batch(
    migration
      .split(";")
      .filter((sql) => sql.trim())
      .map((sql) => db.prepare(sql)),
  );
  expect(
    (await db.prepare("SELECT userId, endpoint FROM pushSubscriptions ORDER BY userId").all())
      .results,
  ).toEqual([
    { userId: "alice", endpoint: "https://push.example.com/alice" },
    { userId: "bob", endpoint: "https://push.example.com/bob" },
  ]);
  await expect(
    db
      .prepare(
        "INSERT INTO pushSubscriptions VALUES ('bob', 'https://push.example.com/alice', 'key', 'auth')",
      )
      .run(),
  ).rejects.toThrow("UNIQUE");
});

test("switching an endpoint's Owner prevents prior financial delivery and preserves both Owners' other devices", async () => {
  const alice = new Ledger(db, "alice");
  const bob = new Ledger(db, "bob");
  const aliceDevice = { ...subscription, endpoint: "https://push.example.com/202" };
  const bobDevice = { ...subscription, endpoint: "https://push.example.com/203" };
  await alice.subscribe(aliceDevice);
  await bob.subscribe(bobDevice);
  await alice.subscribe(subscription);
  await bob.subscribe(subscription);
  expect(
    (
      await db
        .prepare("SELECT userId FROM pushSubscriptions WHERE endpoint = ?")
        .bind(subscription.endpoint)
        .all()
    ).results,
  ).toEqual([{ userId: "bob" }]);
  await alice.unsubscribe(subscription.endpoint);
  for (const user of ["alice", "bob"]) {
    await db
      .prepare(
        "INSERT INTO monthAlerts (userId, month, sentAt, payload) VALUES (?, '2026-10', 1, ?)",
      )
      .bind(user, JSON.stringify({ title: `${user} fixture`, body: "Private fixture amount" }))
      .run();
    await push("deliver", user, "2026-10");
    const endpoints = sent
      .filter(({ url }) => url.startsWith("https://push.example.com/"))
      .map(({ url }) => url)
      .sort();
    expect(endpoints).toEqual(
      user === "alice" ? [aliceDevice.endpoint] : [subscription.endpoint, bobDevice.endpoint],
    );
    sent.length = 0;
  }
  await bob.unsubscribe(subscription.endpoint);
  expect(
    (await db.prepare("SELECT userId, endpoint FROM pushSubscriptions ORDER BY userId").all())
      .results,
  ).toEqual([
    { userId: "alice", endpoint: aliceDevice.endpoint },
    { userId: "bob", endpoint: bobDevice.endpoint },
  ]);
});

test("a delivery snapshot drops an endpoint reassigned before its outbox claim without skipping the Owner's other device", async () => {
  const alice = new Ledger(db, "alice");
  const bob = new Ledger(db, "bob");
  const other = { ...subscription, endpoint: "https://push.example.com/202" };
  await alice.subscribe(subscription);
  await alice.subscribe(other);
  await db
    .prepare("INSERT INTO monthAlerts VALUES ('alice', '2026-10', 1, ?)")
    .bind(JSON.stringify({ title: "Alice fixture", body: "Private fixture amount" }))
    .run();
  const database = new Proxy(db, {
    get(target, property) {
      if (property === "prepare")
        return (sql: string) => {
          const statement = target.prepare(sql);
          if (!sql.startsWith("UPDATE monthAlerts SET payload")) return statement;
          return new Proxy(statement, {
            get(target, property) {
              if (property === "bind")
                return (...values: Parameters<typeof target.bind>) => {
                  const bound = target.bind(...values);
                  return new Proxy(bound, {
                    get(target, property) {
                      if (property === "first")
                        return async () => {
                          await bob.subscribe(subscription);
                          return target.first();
                        };
                      const value = Reflect.get(target, property);
                      return typeof value === "function" ? value.bind(target) : value;
                    },
                  });
                };
              const value = Reflect.get(target, property);
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
        };
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 201 }));
  vi.stubGlobal("fetch", fetch);
  try {
    const env = await runtime.getBindings<Env>();
    await deliverAlert({ ...env, DB: database }, "alice", "2026-10");
    expect(fetch.mock.calls.map(([endpoint]) => endpoint)).toEqual([other.endpoint]);
    expect(
      await db.prepare("SELECT payload FROM monthAlerts WHERE userId = 'alice'").first("payload"),
    ).toBeNull();
    expect(
      (
        await db
          .prepare("SELECT userId FROM pushSubscriptions WHERE endpoint = ?")
          .bind(subscription.endpoint)
          .first()
      )?.userId,
    ).toBe("bob");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("monthly push outboxes survive Cron, claim once, and prune only their user's stale devices in Workers", async () => {
  const today = jakartaDate(Date.now());
  const month = today.slice(0, 7);
  const history = [-3, -2, -1].map((offset) => ({
    counterparty: "Fictional shop",
    amountMinor: 40_000_000,
    occurredAt: monthStart(shiftMonth(month, offset)),
  }));
  await seed("alice", [
    ...history,
    { counterparty: "Fictional shop", amountMinor: 65_000_000, occurredAt: monthStart(month) },
  ]);
  await seed("bob", [
    ...history,
    { counterparty: "Fictional shop", amountMinor: 65_000_000, occurredAt: monthStart(month) },
  ]);
  await push("maybe");
  expect(await db.prepare("SELECT COUNT(*) AS count FROM monthAlerts").first("count")).toBe(0);
  const alice = new Ledger(db, "alice");
  const bob = new Ledger(db, "bob");
  for (const status of [201, 404, 410, 500]) {
    await alice.subscribe({ ...subscription, endpoint: `https://push.example.com/${status}` });
    await bob.subscribe({ ...subscription, endpoint: `https://bob-push.example.com/${status}` });
  }
  await alice.subscribe(subscription);
  await push("maybe-no-vapid");
  expect(await db.prepare("SELECT COUNT(*) AS count FROM monthAlerts").first("count")).toBe(0);
  await alice.savePreferences({ groups: ["rent"] });
  await Promise.all([push("maybe"), push("maybe", "bob")]);
  expect(await db.prepare("SELECT userId FROM monthAlerts ORDER BY userId").all()).toMatchObject({
    results: [{ userId: "alice" }, { userId: "bob" }],
  });
  await alice.savePreferences({ groups: ["rent"] });
  await Promise.all([push("maybe"), push("maybe")]);
  const outboxes = await db
    .prepare("SELECT userId, month, payload FROM monthAlerts ORDER BY userId")
    .all<{ userId: string; month: string; payload: string | null }>();
  expect(outboxes.results).toHaveLength(2);
  expect(outboxes.results[0]).toMatchObject({
    userId: "alice",
    month,
    payload: expect.stringContaining("Pengeluaran jauh di atas kebiasaan"),
  });
  await push("resume");
  await expect
    .poll(() => sent.filter(({ url }) => url.startsWith("https://queue.example.com/")).length)
    .toBe(4);
  await Promise.all([push("deliver", "alice", month), push("deliver", "alice", month)]);
  expect(sent.filter(({ url }) => url.startsWith("https://push.example.com/"))).toHaveLength(4);
  const delivered = sent.find(({ url }) => url === subscription.endpoint);
  expect(delivered?.headers.get("authorization")).toMatch(/^vapid /);
  expect(delivered?.headers.get("content-encoding")).toBe("aes128gcm");
  expect(delivered?.body.byteLength).toBeGreaterThan(0);
  expect(
    await db
      .prepare("SELECT payload FROM monthAlerts WHERE userId = ? AND month = ?")
      .bind("alice", month)
      .first("payload"),
  ).toBeNull();
  const remaining = await db
    .prepare("SELECT endpoint FROM pushSubscriptions WHERE userId = ? ORDER BY endpoint")
    .bind("alice")
    .all<{ endpoint: string }>();
  expect(remaining.results.map(({ endpoint }) => endpoint)).toEqual([
    "https://push.example.com/201",
    "https://push.example.com/500",
  ]);
  expect(
    await db
      .prepare("SELECT COUNT(*) AS count FROM pushSubscriptions WHERE userId = ?")
      .bind("bob")
      .first("count"),
  ).toBe(4);
  await push("deliver", "alice", month);
  await push("maybe");
  expect(sent.filter(({ url }) => url.startsWith("https://push.example.com/"))).toHaveLength(4);
  await bob.unsubscribe(subscription.endpoint);
  expect(
    await db
      .prepare("SELECT COUNT(*) AS count FROM pushSubscriptions WHERE userId = ? AND endpoint = ?")
      .bind("alice", subscription.endpoint)
      .first("count"),
  ).toBe(1);
});

test("dashboard reuses current history and scopes older months and automatic categories to each Owner", async () => {
  const today = "2026-10-09";
  const rows = [
    transaction("Kopi South", 125, "2024-01-01T12:00:00+07:00"),
    transaction("Kopi South", 350, "2026-05-31T23:59:59+07:00"),
    transaction("Kopi South", 500, "2026-10-09T23:59:59+07:00"),
    transaction("Kopi South", 999, "2026-10-10T00:00:00+07:00"),
  ];
  await seed("alice", rows);
  await seed("bob", rows);
  const other = new Ledger(db, "bob");
  await other.setPayeeGroup({ counterparty: "Kopi South", group: "own" });
  const queries: string[] = [];
  const counted = new Proxy(db, {
    get(target, property) {
      if (property === "prepare")
        return (sql: string) => {
          queries.push(sql);
          return target.prepare(sql);
        };
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const ledger = new Ledger(counted, "alice");
  const current = await ledger.dashboard("2026-10", today);
  expect(queries).toHaveLength(6);
  expect(current.data.spentMinor).toBe(500);
  expect(current.data.transactions[0].group).toBe("food");
  expect(current.trends.months.at(-1)?.spentMinor).toBe(500);
  expect(current.latestEmailAt).toBe(0);
  expect(current.unreadReceipts).toBe(0);
  expect(current).not.toHaveProperty("emails");
  expect(JSON.stringify(current)).not.toContain("Internet Transaction Journal");
  expect((await other.dashboard("2026-10", today)).data.spentMinor).toBe(0);
  for (const month of ["2026-05", "2024-01"]) {
    const dashboard = await ledger.dashboard(month, today);
    expect(dashboard.data).toEqual(await ledger.month({ month }));
    expect(dashboard.trends).toEqual(current.trends);
  }
  await ledger.setPayeeGroup({ counterparty: "Kopi South", group: "shopping" });
  const edited = await ledger.dashboard("2026-10", today);
  expect(edited.data.transactions[0].group).toBe("shopping");
  expect(edited.data.suggestions).toEqual([]);
  expect(edited.data.spentMinor).toBe(current.data.spentMinor);
});

test("BCA imports persist explicit transfer evidence and keep the full amount until the Owner confirms", async () => {
  const ledger = new Ledger(db, "alice");
  const { email, transaction } = bcaLayouts.find((row) => row.name === "bca-en-bank-transfer-1")!;
  const month = jakartaDate(transaction!.occurredAt).slice(0, 7);
  const read = async () => (await ledger.dashboard(month, month + "-15")).data;
  expect(await ledger.receive(email, "stale-connection")).toMatchObject({ newTransaction: false });
  expect(await ledger.receive(email, "alice-connection")).toMatchObject({ newTransaction: true });
  expect(await read()).toMatchObject({
    spentMinor: transaction!.amountMinor,
    transactions: [{ bankTransfer: true, group: null }],
  });
  await ledger.setPayeeGroup({
    counterparty: transaction!.counterparty,
    group: "own",
    onlyUnassigned: true,
  });
  expect(await read()).toMatchObject({
    spentMinor: 0,
    transactions: [{ bankTransfer: true, group: "own" }],
  });
  expect((await new Ledger(db, "bob").dashboard(month, month + "-15")).data.transactions).toEqual(
    [],
  );
});

const daily = (user: string, date: string) =>
  db
    .prepare("SELECT spentMinor, txCount FROM ownerDailySpending WHERE userId = ? AND date = ?")
    .bind(user, date)
    .first();
const revisionOf = async (user: string) =>
  Number(
    await db
      .prepare("SELECT revision FROM ownerHomeState WHERE userId = ?")
      .bind(user)
      .first("revision"),
  );
const rowCount = (table: "transactions" | "liveTransactions", user: string) =>
  db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE userId = ?`).bind(user).first("n");
const idOf = (user: string, amountMinor: number) =>
  db
    .prepare("SELECT _id FROM transactions WHERE userId = ? AND amountMinor = ?")
    .bind(user, amountMinor)
    .first<string>("_id");
const mark = (id: string) =>
  db
    .prepare("SELECT deletedAt, deletedBy, deletedConsentId FROM transactions WHERE _id = ?")
    .bind(id)
    .first<{
      deletedAt: number | null;
      deletedBy: string | null;
      deletedConsentId: string | null;
    }>();

test("deleting a Gmail Transaction marks it, fixes the day total and revision once, and a later sync cannot bring it back", async () => {
  const alice = new Ledger(db, "alice");
  const bob = new Ledger(db, "bob");
  await alice.receive(bcaQrisEmail, "alice-connection");
  await bob.receive(bcaQrisEmail, "bob-connection");
  const [{ _id }] = (await alice.payee(payeeKey(bcaQrisTransaction.counterparty), "2026-10-09"))
    .transactions;
  const day = jakartaDate(bcaQrisTransaction.occurredAt);
  const spent = { spentMinor: bcaQrisTransaction.amountMinor, txCount: 1 };
  expect(await daily("alice", day)).toEqual(spent);
  const before = await revisionOf("alice");
  const bobBefore = await revisionOf("bob");

  const started = Date.now();
  await expect(alice.deleteTransaction(_id)).resolves.toEqual({ deleted: true, id: _id });

  const marked = await mark(_id);
  expect(marked).toMatchObject({ deletedBy: "owner", deletedConsentId: null });
  expect(marked!.deletedAt).toBeGreaterThanOrEqual(started);
  expect(marked!.deletedAt).toBeLessThanOrEqual(Date.now());
  expect(await rowCount("transactions", "alice")).toBe(1);
  expect(await rowCount("liveTransactions", "alice")).toBe(0);
  expect(await daily("alice", day)).toBeNull();
  expect(await revisionOf("alice")).toBe(before + 1);
  expect(await revisionOf("bob")).toBe(bobBefore);
  expect(await rowCount("liveTransactions", "bob")).toBe(1);
  expect(await daily("bob", day)).toEqual(spent);
  expect((await alice.recentEmails())[0].parse).toEqual({ status: "parsed", transactionId: _id });
  expect(await alice.isParsed(bcaQrisEmail.gmailMessageId, "alice@gmail.example.com")).toBe(true);
  expect(await alice.receive(bcaQrisEmail, "alice-connection")).toEqual({
    inserted: false,
    newTransaction: false,
  });
  expect(await rowCount("liveTransactions", "alice")).toBe(0);
  expect((await alice.payee(payeeKey(bcaQrisTransaction.counterparty), "2026-10-09")).count).toBe(
    0,
  );
});

test("a hard delete of a deleted row or of its email takes nothing from the day total a second time", async () => {
  const alice = new Ledger(db, "alice");
  await seed("alice", [
    transaction("Cafe", 40_000, "2026-10-12T10:00:00+07:00"),
    transaction("Kiosk", 25_000, "2026-10-12T11:00:00+07:00"),
  ]);
  const [cafe, kiosk] = await Promise.all([idOf("alice", 40_000), idOf("alice", 25_000)]);
  await alice.deleteTransaction(cafe!);
  const kept = { spentMinor: 25_000, txCount: 1 };
  expect(await daily("alice", "2026-10-12")).toEqual(kept);
  const revision = await revisionOf("alice");

  await db.prepare("DELETE FROM transactions WHERE _id = ?").bind(cafe).run();
  expect(await daily("alice", "2026-10-12")).toEqual(kept);
  expect(await revisionOf("alice")).toBe(revision);

  await alice.deleteTransaction(kiosk!);
  expect(await daily("alice", "2026-10-12")).toBeNull();
  const emailId = await db
    .prepare("SELECT emailId FROM transactions WHERE _id = ?")
    .bind(kiosk)
    .first<string>("emailId");
  await db.prepare("DELETE FROM inboundEmails WHERE _id = ?").bind(emailId).run();
  expect(await rowCount("transactions", "alice")).toBe(0);
  expect(await daily("alice", "2026-10-12")).toBeNull();
});

test("a reference copy of a deleted Transaction stays out and announces nothing", async () => {
  const alice = new Ledger(db, "alice");
  const fixture = appleFixtures[0];
  expect(await alice.receive(fixture.email, "alice-connection")).toEqual({
    inserted: true,
    newTransaction: true,
  });
  const name = payeeKey(fixture.transaction.counterparty);
  const [{ _id }] = (await alice.payee(name, "2026-10-09")).transactions;
  await alice.deleteTransaction(_id);

  expect(
    await alice.receive(
      { ...fixture.email, gmailMessageId: "copy-after-delete" },
      "alice-connection",
    ),
  ).toEqual({ inserted: true, newTransaction: false });

  expect(await rowCount("liveTransactions", "alice")).toBe(0);
  expect(await rowCount("transactions", "alice")).toBe(1);
  expect((await alice.payee(name, "2026-10-09")).count).toBe(0);
  expect(
    await db
      .prepare("SELECT COUNT(*) AS n FROM ownerDailySpending WHERE userId = 'alice'")
      .first("n"),
  ).toBe(0);
  expect((await alice.recentEmails())[0].parse).toEqual({ status: "parsed", transactionId: _id });
});

test("a second delete succeeds and keeps the first mark, while an unknown or foreign id is a 404 that touches nothing", async () => {
  const alice = new Ledger(db, "alice");
  const bob = new Ledger(db, "bob");
  await bob.receive(bcaQrisEmail, "bob-connection");
  const [{ _id }] = (await bob.payee(payeeKey(bcaQrisTransaction.counterparty), "2026-10-09"))
    .transactions;

  await expect(alice.deleteTransaction(_id)).rejects.toMatchObject({ status: 404 });
  await expect(alice.deleteTransaction("no-such-id")).rejects.toMatchObject({ status: 404 });
  expect(await mark(_id)).toEqual({ deletedAt: null, deletedBy: null, deletedConsentId: null });
  expect(await rowCount("liveTransactions", "bob")).toBe(1);

  await bob.deleteTransaction(_id);
  const first = await mark(_id);
  await expect(bob.deleteTransaction(_id)).resolves.toEqual({ deleted: true, id: _id });
  expect(await mark(_id)).toEqual(first);
  await expect(alice.deleteTransaction(_id)).rejects.toMatchObject({ status: 404 });
});

test("a Payee moved to My accounts and back changes the day total only by its live Transactions", async () => {
  const alice = new Ledger(db, "alice");
  await seed("alice", [
    transaction("Cafe", 40_000, "2026-10-12T10:00:00+07:00"),
    transaction("Cafe", 25_000, "2026-10-12T11:00:00+07:00"),
  ]);
  await alice.deleteTransaction((await idOf("alice", 40_000))!);
  expect(await daily("alice", "2026-10-12")).toEqual({ spentMinor: 25_000, txCount: 1 });

  await alice.setPayeeGroup({ counterparty: "Cafe", group: "own" });
  expect(await daily("alice", "2026-10-12")).toEqual({ spentMinor: 0, txCount: 1 });
  await alice.setPayeeGroup({ counterparty: "Cafe", group: "food" });
  expect(await daily("alice", "2026-10-12")).toEqual({ spentMinor: 25_000, txCount: 1 });
});

test("an edit to a deleted row moves no total, and clearing the mark counts the Transaction once again", async () => {
  const alice = new Ledger(db, "alice");
  await seed("alice", [
    transaction("Cafe", 40_000, "2026-10-12T10:00:00+07:00"),
    transaction("Kiosk", 25_000, "2026-10-12T11:00:00+07:00"),
  ]);
  const id = (await idOf("alice", 40_000))!;
  await alice.deleteTransaction(id);
  const kept = { spentMinor: 25_000, txCount: 1 };
  const revision = await revisionOf("alice");

  await db.prepare("UPDATE transactions SET amountMinor = 90_000 WHERE _id = ?").bind(id).run();
  expect(await daily("alice", "2026-10-12")).toEqual(kept);
  expect(await revisionOf("alice")).toBe(revision);

  await db
    .prepare("UPDATE transactions SET deletedAt = NULL, deletedBy = NULL WHERE _id = ?")
    .bind(id)
    .run();
  expect(await daily("alice", "2026-10-12")).toEqual({ spentMinor: 115_000, txCount: 2 });
  expect(await revisionOf("alice")).toBe(revision + 1);
  expect(await rowCount("liveTransactions", "alice")).toBe(2);
});

test("the mark is all or nothing: a deleter needs a time, and the time needs a deleter", async () => {
  await seed("alice", [transaction("Cafe", 40_000, "2026-10-12T10:00:00+07:00")]);
  const id = (await idOf("alice", 40_000))!;
  const update = (set: string) =>
    db.prepare(`UPDATE transactions SET ${set} WHERE _id = ?`).bind(id).run();
  await expect(update("deletedBy = 'owner'")).rejects.toThrow(/CHECK/i);
  await expect(update("deletedAt = 1")).rejects.toThrow(/CHECK/i);
  await expect(update("deletedAt = 1, deletedBy = 'robot'")).rejects.toThrow(/CHECK/i);
  expect(await mark(id)).toEqual({ deletedAt: null, deletedBy: null, deletedConsentId: null });
});

test("every Ledger read leaves a deleted Transaction out", async () => {
  const alice = new Ledger(db, "alice");
  await seed("alice", [
    transaction("Cafe", 40_000, "2026-10-05T10:00:00+07:00"),
    transaction("Kiosk", 70_000, "2026-09-05T10:00:00+07:00"),
  ]);
  const today = "2026-10-09";
  const before = await alice.dashboard("2026-10", today);
  expect(before.data.earliestMonth).toBe("2026-09");
  expect((await alice.spending("2026-09-01", "2026-10-01")).spentMinor).toBe(70_000);
  await alice.deleteTransaction((await idOf("alice", 70_000))!);

  const after = await alice.dashboard("2026-10", today);
  expect(after.data.earliestMonth).toBe("2026-10");
  expect((await alice.payee(payeeKey("Kiosk"), today)).count).toBe(0);
  expect((await alice.month({ month: "2026-09" })).transactions).toEqual([]);
  expect((await alice.history(today)).map(({ amountMinor }) => amountMinor)).toEqual([40_000]);
  expect((await alice.spending("2026-09-01", "2026-10-01")).spentMinor).toBe(0);
  expect(
    (await alice.exportReport({ period: "monthly", anchorDate: "2026-09-15", today })).transactions,
  ).toEqual([]);
  expect(JSON.stringify(await alice.trends(today))).not.toContain("70000");
});

test("the live view lists every column of the table, so a new column cannot go missing from reads", async () => {
  const columns = async (table: string) =>
    (
      await db
        .prepare(`SELECT name FROM pragma_table_xinfo('${table}') ORDER BY name`)
        .all<{ name: string }>()
    ).results.map(({ name }) => name);
  expect(await columns("liveTransactions")).toEqual(await columns("transactions"));
});
