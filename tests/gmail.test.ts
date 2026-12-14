// @vitest-environment node
import { applyMigrations } from "../scripts/local-schema.mjs";
import { walletReceipt, incomingReceipt } from "./fixtures/receipt";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { Miniflare } from "miniflare";
import webpush from "web-push";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { defaultPreferences } from "../domain/preferences";
import { payeeKey } from "../domain/payee";
import { jakartaDate, monthStart, shiftMonth } from "../domain/spendingRules";
import type { Job } from "../worker/env";
import { Ledger } from "../worker/ledger";
import { bcaQrisEmail } from "./fixtures/bca";
import { appleFixtures } from "./fixtures/apple";

let runtime: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
let privateKey: CryptoKey;
const requests: { url: URL; headers: Headers; body: string }[] = [];
const jobs: Job[] = [];
let messages: Record<
  string,
  {
    from: string;
    subject: string;
    receivedAt?: number;
    authentication?: string;
    labels?: string[];
    size?: number;
    html?: string;
    fail?: boolean;
    attachment?: string;
  }
> = {};
let nextPage: string | undefined;
let pageIds: Record<string, string[]> = {};
let beforeBody: (() => Promise<void>) | undefined;
let beforeReply: (() => Promise<void>) | undefined;
let modelReply: string | null;
let tokenExpired = false;
let quotaLimited = false;
let revokeFails = false;
const address = (user: string) => `${user}@gmail.example.com`;
const json = (value: unknown, status = 200) => Response.json(value, { status });

beforeAll(async () => {
  const vapid = webpush.generateVAPIDKeys();
  const pair = await generateKeyPair("RS256", { extractable: true });
  privateKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "fixture", alg: "RS256", use: "sig" };
  const bundle = await build({
    stdin: {
      contents: `import app from './worker/index';
        export default {
          ...app,
          async fetch(request, env) {
            const url = new URL(request.url);
            if (url.pathname === '/__job') {
              const result = { acked: 0, retried: 0 };
              await app.queue({messages:[{body:await request.json(),ack(){result.acked++},retry(){result.retried++}}]},env);
              return Response.json(result);
            }
            if (url.pathname === '/__cron') {await app.scheduled(null,env);return Response.json({ok:true});}
            return app.fetch(request,env);
          },
          async queue(batch) {
            for (const message of batch.messages) await fetch('https://jobs.fixture/',{method:'POST',body:JSON.stringify(message.body)});
          }
        }`,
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
    queueProducers: { JOBS: "gmail" },
    queueConsumers: { gmail: { maxBatchSize: 1, maxBatchTimeout: 0 } },
    bindings: {
      SUMOPOD_API_KEY: "fictional-key",
      SUMOPOD_MODEL: "deepseek-fixture",
      FUD_AGENT_OWNER_ID: "alice",
      FUD_RECEIPT_AI: "masked-v1",
      WORKOS_CLIENT_ID: "client_fixture",
      WORKOS_ISSUER: "https://api.workos.com",
      APP_ORIGIN: "https://fud.fixture",
      GMAIL_CLIENT_ID: "google_fixture",
      GMAIL_CLIENT_SECRET: "fixture-client-secret",
      GMAIL_REDIRECT_URI: "https://fud.fixture/api/fud/gmail/callback",
      TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64url"),
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
      VAPID_SUBJECT: "mailto:fictional@example.com",
    },
    outboundService: async (request: Request) => {
      const url = new URL(request.url);
      const body = await request.text();
      requests.push({ url, headers: new Headers(request.headers), body });
      if (url.hostname === "ai.sumopod.com") {
        if (beforeReply) await beforeReply();
        if (modelReply === null) return json({ error: "private provider error" }, 503);
        return json({ choices: [{ finish_reason: "stop", message: { content: modelReply } }] });
      }
      if (url.hostname === "jobs.fixture") {
        jobs.push(JSON.parse(body));
        return json({});
      }
      if (url.hostname === "api.workos.com") return json({ keys: [jwk] });
      if (url.pathname === "/token") {
        const form = new URLSearchParams(body);
        const user = (form.get("code") ?? form.get("refresh_token") ?? "alice").split("-")[0];
        return json({
          access_token: `${user}-access-sensitive`,
          refresh_token: `${user}-refresh-sensitive`,
          expires_in: tokenExpired ? 1 : 3600,
          token_type: "Bearer",
          scope: "https://www.googleapis.com/auth/gmail.readonly",
        });
      }
      if (url.pathname === "/revoke") return json({}, revokeFails ? 503 : 200);
      const user =
        request.headers.get("authorization")?.replace("Bearer ", "").split("-")[0] ?? "alice";
      if (url.pathname.endsWith("/profile")) return json({ emailAddress: address(user) });
      if (url.pathname.endsWith("/messages") && quotaLimited)
        return json({ error: { errors: [{ reason: "rateLimitExceeded" }] } }, 403);
      if (url.pathname.endsWith("/messages")) {
        const ids = pageIds[url.searchParams.get("pageToken") ?? ""] ?? Object.keys(messages);
        if (ids.length === 0 && !(nextPage && !url.searchParams.has("pageToken")))
          return new Response(null, { status: 204 });
        return json({
          messages: ids.map((id) => ({ id })),
          ...(nextPage && !url.searchParams.has("pageToken") ? { nextPageToken: nextPage } : {}),
        });
      }
      const id = url.pathname.split("/").at(-1)!;
      const message = messages[id];
      if (!message) return json({}, 404);
      const payload = {
        mimeType: "multipart/mixed",
        headers: [
          { name: "From", value: message.from },
          { name: "Subject", value: message.subject },
          ...(message.authentication
            ? [{ name: "Authentication-Results", value: message.authentication }]
            : []),
        ],
        parts: [
          {
            mimeType: "text/html",
            headers: [{ name: "Content-Type", value: "text/html; charset=utf-8" }],
            body: { data: Buffer.from(message.html ?? bcaQrisEmail.html!).toString("base64url") },
          },
          ...(message.attachment
            ? [
                {
                  mimeType: "text/plain",
                  filename: "private.txt",
                  body: {
                    attachmentId: "private-attachment",
                    data: Buffer.from(message.attachment).toString("base64url"),
                  },
                },
              ]
            : []),
        ],
      };
      if (url.searchParams.get("format") === "full") {
        if (beforeBody) {
          const hook = beforeBody;
          beforeBody = undefined;
          await hook();
        }
        if (message.fail) return json({ error: "private provider detail" }, 503);
      }
      return json({
        id,
        internalDate: String((message.receivedAt ??= Date.now() - 1000)),
        sizeEstimate: message.size ?? 12_000,
        ...(message.labels?.length === 0 ? {} : { labelIds: message.labels ?? ["INBOX"] }),
        payload:
          url.searchParams.get("format") === "metadata" ? { headers: payload.headers } : payload,
      });
    },
  });
  db = await runtime.getD1Database("DB");
  await applyMigrations(db);
}, 30_000);

afterAll(async () => runtime?.dispose());
beforeEach(async () => {
  await db.batch(
    [
      "aiUsage",
      "apiMetrics",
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
      "gmailStates",
    ].map((table) => db.prepare(`DELETE FROM ${table}`)),
  );
  requests.length = 0;
  jobs.length = 0;
  messages = {};
  nextPage = undefined;
  pageIds = {};
  beforeBody = undefined;
  beforeReply = undefined;
  modelReply = JSON.stringify({ amount: 1, party: 0, kind: "payment" });
  tokenExpired = false;
  quotaLimited = false;
  revokeFails = false;
});

async function jwt(
  user = "alice",
  session = `session-${user}`,
  claims: Record<string, unknown> = {},
) {
  return new SignJWT({ sid: session, client_id: "client_fixture", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "fixture" })
    .setIssuer("https://api.workos.com")
    .setSubject(user)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(privateKey);
}

async function call(path: string, user = "alice", body?: unknown, token?: string) {
  return runtime.dispatchFetch(`https://worker.fixture${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: `Bearer ${token ?? (await jwt(user))}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function connect(user = "alice", sources = ["bca"], days = 30) {
  const begin = await call("/gmail/connect", user, { sources, days });
  expect(begin.status).toBe(200);
  const authorization = await authorizationUrl(begin);
  expect(authorization.searchParams.get("scope")).toBe(
    "https://www.googleapis.com/auth/gmail.readonly",
  );
  expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
  const state = authorization.searchParams.get("state")!;
  const callback = await call("/gmail/callback", user, { state, code: `${user}-code` });
  expect(callback.status).toBe(200);
  const exchange = requests.filter(({ url }) => url.pathname === "/token").at(-1)!;
  const verifier = new URLSearchParams(exchange.body).get("code_verifier")!;
  expect(createHash("sha256").update(verifier).digest("base64url")).toBe(
    authorization.searchParams.get("code_challenge"),
  );
  const row = await db
    .prepare("SELECT id, tokens FROM gmailConnections WHERE userId=?")
    .bind(user)
    .first<{ id: string; tokens: string }>();
  expect(row!.tokens).not.toContain("sensitive");
  expect(row!.tokens).toMatch(/^v1\./);
  return { kind: "gmail" as const, userId: user, connectionId: row!.id };
}

async function run(job: Job) {
  const response = await runtime.dispatchFetch("https://worker.fixture/__job", {
    method: "POST",
    body: JSON.stringify(job),
  });
  return response.json();
}

async function authorizationUrl(response: { json(): Promise<unknown> }) {
  const value = await response.json();
  if (
    typeof value !== "object" ||
    value === null ||
    !("url" in value) ||
    typeof value.url !== "string"
  )
    throw new Error("Expected an authorization URL.");
  return new URL(value.url);
}

const receipt = (fields: Partial<(typeof messages)[string]> = {}) => ({
  from: "PRIVATE DISPLAY NAME <bca@bca.co.id>",
  subject: "Internet Transaction Journal",
  ...fields,
});

async function dashboard(user: string) {
  const response = await call("/dashboard?month=2026-10&today=2026-10-09", user);
  expect(response.status).toBe(200);
  return response.json();
}

test("untrusted preferences cannot choose an Owner, skip onboarding, or persist invalid amounts and Groups", async () => {
  expect(await dashboard("alice")).toMatchObject({ preferences: defaultPreferences });
  expect(await dashboard("bob")).toMatchObject({ preferences: defaultPreferences });
  const input = { groups: ["food"] };
  expect(
    (
      await runtime.dispatchFetch("https://worker.fixture/preferences", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
    ).status,
  ).toBe(401);
  expect((await call("/preferences", "alice", input, "forged.token.here")).status).toBe(401);
  for (const value of [
    null,
    [],
    {},
    { ...input, bigThresholdMinor: 1 },
    ...[[], ["food", "food"], ["unknown"], ["food", 1], "food", null].map((groups) => ({
      ...input,
      groups,
    })),
    { ...input, userId: "bob" },
    { ...input, onboarded: false },
    { ...input, onboarded: true },
    { ...input, extra: true },
  ])
    expect((await call("/preferences", "alice", value)).status).toBe(400);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM ownerPreferences").first("n")).toBe(0);

  const saved = await call("/preferences?userId=bob", "alice", input);
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ ...input, onboarded: true });
  expect(await dashboard("bob")).toMatchObject({ preferences: defaultPreferences });
  const bobInput = { groups: defaultPreferences.groups };
  expect((await call("/preferences", "bob", bobInput)).status).toBe(200);
  expect(await dashboard("bob")).toMatchObject({ preferences: { ...bobInput, onboarded: true } });
  expect(await dashboard("alice")).toHaveProperty("preferences.groups", input.groups);
  expect((await call("/preferences", "alice", { ...input, groups: ["food", "food"] })).status).toBe(
    400,
  );
  expect(await dashboard("alice")).toHaveProperty("preferences.groups", input.groups);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM ownerPreferences").first("n")).toBe(2);
  expect(requests.every(({ url }) => url.hostname === "api.workos.com")).toBe(true);
  expect(jobs).toEqual([]);
});

test("Changes to selected Groups preserve total spending comparisons and alerts", async () => {
  const rows = [
    ...["07", "08", "09"].flatMap((month) => [
      { date: `2026-${month}-01`, name: "Fictional cafe", amount: 40_000_000 },
      { date: `2026-${month}-01`, name: "Fictional cafe", amount: 10_000_000, credit: true },
      { date: `2026-${month}-01`, name: "Fictional rent", amount: 90_000_000 },
    ]),
    { date: "2026-10-01", name: "Fictional cafe", amount: 65_000_000 },
    { date: "2026-10-01", name: "Fictional cafe", amount: 5_000_000, credit: true },
    { date: "2026-10-01", name: "Fictional rent", amount: 100_000_000 },
    { date: "2026-10-09", name: "Fictional rent", amount: 90_000_000, credit: true },
    { date: "2026-10-01", name: "Fictional account", amount: 200_000_000 },
    { date: "2026-10-01", name: "Fictional foreign", amount: 200_000_000, currency: "USD" },
  ];
  for (const user of ["alice", "bob"]) {
    await db
      .prepare(
        `INSERT INTO inboundEmails (userId, _id, _creationTime, mailbox, gmailMessageId, "from", subject, receivedAt, parse) VALUES (?, 'fixture', 0, 'fixture@example.com', 'fixture', 'fixture@example.com', 'fixture', 0, '{"status":"unrecognized"}')`,
      )
      .bind(user)
      .run();
    await db.batch(
      rows.map((row, index) =>
        db
          .prepare(
            "INSERT INTO transactions (userId, _id, _creationTime, emailId, amountMinor, currency, direction, counterparty, payeeKey, occurredAt, parserId) VALUES (?, ?, 0, 'fixture', ?, ?, ?, ?, ?, ?, 'fixture')",
          )
          .bind(
            user,
            String(index),
            row.amount,
            "currency" in row ? row.currency : "IDR",
            "credit" in row && row.credit ? "credit" : "debit",
            row.name,
            payeeKey(row.name),
            Date.parse(`${row.date}T23:59:59.999+07:00`),
          ),
      ),
    );
    for (const [counterparty, group] of [
      ["Fictional cafe", "food"],
      ["Fictional rent", "rent"],
      ["Fictional account", "own"],
      ["Fictional foreign", "travel"],
    ])
      expect((await call("/payee-group", user, { counterparty, group })).status).toBe(200);
  }
  const monthRows = rows.filter(({ date }) => date.startsWith("2026-10"));
  const groupTotals = [
    { group: "own", amountMinor: 200_000_000, count: 1 },
    { group: "food", amountMinor: 60_000_000, count: 2 },
    { group: "rent", amountMinor: 10_000_000, count: 2 },
    { group: "travel", amountMinor: 0, count: 1 },
  ];
  const against = [
    { group: "food", amountMinor: 60_000_000, usualMinor: 30_000_000 },
    { group: "rent", amountMinor: 10_000_000, usualMinor: 90_000_000 },
  ];
  const bobBefore = await dashboard("bob");
  const before = await dashboard("alice");
  expect(before).toMatchObject({
    preferences: defaultPreferences,
    data: {
      spentMinor: 70_000_000,
      usualSpentMinor: 120_000_000,
      groups: groupTotals,
      against,
      transactions: expect.arrayContaining(
        monthRows.map((row) =>
          expect.objectContaining({
            counterparty: row.name,
            amountMinor: row.amount,
            direction: "credit" in row && row.credit ? "credit" : "debit",
          }),
        ),
      ),
    },
    trends: {
      months: [
        ...["07", "08", "09"].map((month) => ({
          month: `2026-${month}`,
          spentMinor: 120_000_000,
        })),
        {
          month: "2026-10",
          spentMinor: 70_000_000,
        },
      ],
    },
  });
  expect(before).toHaveProperty("data.transactions.length", 6);
  expect(before).not.toHaveProperty("data.bigMinor");
  expect(before).not.toHaveProperty("data.transactions.0.big");
  const payeeMonths = [
    ...["07", "08", "09"].map((month) => ({ month: `2026-${month}`, amountMinor: 90_000_000 })),
    { month: "2026-10", amountMinor: 10_000_000 },
  ];
  const beforePayee = await call("/payee?name=FICTIONAL%20RENT&today=2026-10-09");
  expect(beforePayee.status).toBe(200);
  expect(await beforePayee.json()).toMatchObject({
    spentMinor: 280_000_000,
    months: payeeMonths,
  });
  const now = Date.parse("2026-10-09T23:59:59.999+07:00");
  expect(await new Ledger(db, "alice").alert(now)).toBeNull();

  const input = { groups: ["food"] };
  expect((await call("/preferences", "alice", input)).status).toBe(200);
  const after = await dashboard("alice");
  expect(after).toMatchObject({
    preferences: { ...input, onboarded: true },
    data: {
      spentMinor: 70_000_000,
      usualSpentMinor: 120_000_000,
      spentPace: {
        usual: Array(31).fill(120_000_000),
        amounts: [...Array(8).fill(160_000_000), 70_000_000],
      },
      groups: groupTotals,
      against,
      transactions: expect.arrayContaining(
        monthRows.map((row) =>
          expect.objectContaining({
            counterparty: row.name,
            amountMinor: row.amount,
            direction: "credit" in row && row.credit ? "credit" : "debit",
          }),
        ),
      ),
    },
    trends: {
      months: [
        ...["07", "08", "09"].map((month) => ({
          month: `2026-${month}`,
          spentMinor: 120_000_000,
        })),
        { month: "2026-10", spentMinor: 70_000_000 },
      ],
      groups: [
        {
          group: "food",
          amountMinor: 60_000_000,
          usualMinor: 30_000_000,
          months: [30_000_000, 30_000_000, 30_000_000, 60_000_000],
        },
        {
          group: "rent",
          amountMinor: 10_000_000,
          usualMinor: 90_000_000,
          months: [90_000_000, 90_000_000, 90_000_000, 10_000_000],
        },
      ],
    },
  });
  expect(after).toHaveProperty("data.transactions.length", 6);
  const pastResponse = await call("/dashboard?month=2026-08&today=2026-10-09");
  expect(pastResponse.status).toBe(200);
  expect(await pastResponse.json()).toMatchObject({
    data: { spentMinor: 120_000_000 },
  });
  const afterPayee = await call("/payee?name=FICTIONAL%20RENT&today=2026-10-09");
  expect(afterPayee.status).toBe(200);
  expect(await afterPayee.json()).toMatchObject({
    spentMinor: 280_000_000,
    months: payeeMonths,
  });
  expect(await new Ledger(db, "alice").alert(now)).toBeNull();
  expect(await dashboard("bob")).toEqual(bobBefore);
  expect(await new Ledger(db, "bob").alert(now)).toBeNull();
  expect(await db.prepare("SELECT COUNT(*) AS n FROM monthAlerts").first("n")).toBe(0);
  expect(requests.every(({ url }) => url.hostname === "api.workos.com")).toBe(true);
  expect(jobs).toEqual([]);
});

test("forged or wrong-client sessions cannot select another user's data; user query parameters carry no authority", async () => {
  expect((await runtime.dispatchFetch("https://worker.fixture/gmail")).status).toBe(401);
  expect(
    (
      await call(
        "/gmail",
        "alice",
        undefined,
        await jwt("alice", "session-alice", { client_id: "other_client" }),
      )
    ).status,
  ).toBe(401);
  expect((await call("/gmail", "alice", undefined, "forged.token.here")).status).toBe(401);
  await connect("alice");
  const bob = await call("/gmail?userId=alice", "bob");
  expect(await bob.json()).toEqual({ configured: true, connection: null });
  expect(
    (
      await call("/gmail/connect", "bob", {
        sources: ["bca"],
        days: 30,
        userId: "alice",
        q: "in:anywhere",
      })
    ).status,
  ).toBe(400);
  expect((await call("/inbound/email", "alice", {})).status).toBe(404);
});

test("OAuth state rejects another session, another user, expiry and replay before exchanging a code", async () => {
  const begin = await call("/gmail/connect", "alice", { sources: ["bca"], days: 30 });
  const state = (await authorizationUrl(begin)).searchParams.get("state")!;
  expect((await call("/gmail/callback", "bob", { state, code: "bob-code" })).status).toBe(400);
  expect(
    (
      await call(
        "/gmail/callback",
        "alice",
        { state, code: "alice-code" },
        await jwt("alice", "other-session"),
      )
    ).status,
  ).toBe(400);
  expect(requests.some(({ url }) => url.pathname === "/token")).toBe(false);
  expect((await call("/gmail/callback", "alice", { state, code: "alice-code" })).status).toBe(200);
  expect((await call("/gmail/callback", "alice", { state, code: "alice-code" })).status).toBe(400);
  expect(requests.filter(({ url }) => url.pathname === "/token")).toHaveLength(1);
  const again = await call("/gmail/connect", "alice", { sources: ["bca"], days: 30 });
  const expired = (await authorizationUrl(again)).searchParams.get("state")!;
  await db.prepare("UPDATE gmailStates SET expiresAt=0").run();
  expect(
    (await call("/gmail/callback", "alice", { state: expired, code: "alice-code" })).status,
  ).toBe(400);
});

test("metadata admission reads selected archived receipts and blocks unrelated or oversized bodies", async () => {
  const job = await connect();
  messages = {
    valid: receipt({ labels: [], attachment: "PRIVATE ATTACHMENT CONTENT" }),
    lookalike: receipt({ from: "bca@bca.co.id.attacker.example" }),
    marketing: receipt({ subject: "Internet Transaction Journal promotion" }),
    unselected: receipt({ from: "no-reply@grab.com", subject: "Your Grab E-Receipt" }),
    old: receipt({ receivedAt: Date.now() - 100 * 86_400_000 }),
    large: receipt({ size: 300_000 }),
    spam: receipt({ labels: ["SPAM"] }),
  };
  expect(await run(job)).toEqual({ acked: 1, retried: 0 });
  const full = requests.filter(({ url }) => url.searchParams.get("format") === "full");
  expect(full.map(({ url }) => url.pathname.split("/").at(-1))).toEqual(["valid"]);
  expect(requests.some(({ url }) => url.pathname.includes("/attachments/"))).toBe(false);
  const list = requests.find(({ url }) => url.pathname.endsWith("/messages"))!;
  expect(list.url.searchParams.get("q")).toContain("from:bca@bca.co.id");
  expect(list.url.searchParams.get("q")).not.toContain("grab.com");
  const stored = await db.prepare('SELECT "from",subject,parse FROM inboundEmails').all();
  expect(stored.results).toHaveLength(1);
  expect(stored.results[0]).toMatchObject({
    from: "bca@bca.co.id",
    subject: "Internet Transaction Journal",
  });
  expect(JSON.stringify(stored.results)).not.toContain("PRIVATE");
  expect(
    (
      await db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='emailBodies'")
        .all()
    ).results,
  ).toEqual([]);
  expect(
    (
      await db
        .prepare(
          "SELECT name FROM pragma_table_info('inboundEmails') WHERE name IN ('text','html','body')",
        )
        .all()
    ).results,
  ).toEqual([]);
  expect(
    (await db.prepare("SELECT COUNT(*) AS n FROM transactions").first<{ n: number }>())!.n,
  ).toBe(1);
});

test("Apple body reads require the connected sender, SENT label and forwarded subject", async () => {
  const job = await connect("alice", ["apple"]);
  const apple = appleFixtures[0].email;
  messages = {
    own: { from: address("alice"), subject: apple.subject, labels: ["SENT"], html: apple.html },
    other: { from: address("bob"), subject: apple.subject, labels: ["SENT"], html: apple.html },
    received: {
      from: address("alice"),
      subject: apple.subject,
      labels: ["INBOX"],
      html: apple.html,
    },
  };
  await run(job);
  expect(
    requests
      .filter(({ url }) => url.searchParams.get("format") === "full")
      .map(({ url }) => url.pathname.split("/").at(-1)),
  ).toEqual(["own"]);
  expect(
    (await db.prepare("SELECT COUNT(*) AS n FROM transactions").first<{ n: number }>())!.n,
  ).toBe(1);
});

test("empty Gmail windows advance the Sync Cursor so Cron can import later receipts", async () => {
  const job = await connect();
  const before = await db
    .prepare("SELECT syncedThrough FROM gmailConnections WHERE userId='alice'")
    .first<{ syncedThrough: number }>();
  expect(await run(job)).toEqual({ acked: 1, retried: 0 });
  const complete = await db
    .prepare(
      "SELECT syncedThrough,runId,lastError,lastImportedAt FROM gmailConnections WHERE userId='alice'",
    )
    .first<{ syncedThrough: number; lastImportedAt: number }>();
  expect(complete).toMatchObject({ runId: null, lastError: null });
  expect(complete!.syncedThrough).toBeGreaterThan(before!.syncedThrough);
  expect(complete!.lastImportedAt).toBeGreaterThanOrEqual(complete!.syncedThrough);
  expect(requests.filter(({ url }) => url.searchParams.has("format"))).toHaveLength(0);

  await expect.poll(() => jobs).toEqual([job]);
  jobs.length = 0;
  await db
    .prepare("UPDATE gmailConnections SET lastImportedAt=? WHERE userId='alice'")
    .bind(Date.now() - 60 * 60_000)
    .run();
  messages = { fresh: receipt() };
  await runtime.dispatchFetch("https://worker.fixture/__cron");
  await expect.poll(() => jobs).toEqual([job]);
  expect(await run(jobs[0])).toEqual({ acked: 1, retried: 0 });
  expect(await db.prepare("SELECT COUNT(*) AS n FROM transactions").first("n")).toBe(1);
  expect(await (await call("/gmail")).json()).toMatchObject({
    connection: { status: "idle", error: null },
  });
});

test("quota and body failures keep the page cursor; retry skips committed bodies and completes pagination", async () => {
  const job = await connect();
  messages = { first: receipt(), second: receipt({ fail: true }), third: receipt() };
  pageIds = { "": ["first", "second"], "page-two": ["third"] };
  nextPage = "page-two";
  quotaLimited = true;
  expect(await run(job)).toEqual({ acked: 0, retried: 1 });
  expect(
    (await db.prepare("SELECT lastError FROM gmailConnections WHERE userId='alice'").first())!
      .lastError,
  ).toBe("temporary");
  quotaLimited = false;
  expect(await run(job)).toEqual({ acked: 0, retried: 1 });
  const paused = await db
    .prepare("SELECT runFrom,syncedThrough,pageToken FROM gmailConnections WHERE userId='alice'")
    .first();
  expect(paused).toMatchObject({ pageToken: null });
  expect(paused!.runFrom).toBe(paused!.syncedThrough);
  messages.second.fail = false;
  expect(await run(job)).toEqual({ acked: 1, retried: 0 });
  expect(
    (await db.prepare("SELECT pageToken FROM gmailConnections WHERE userId='alice'").first())!
      .pageToken,
  ).toBe("page-two");
  await run(job);
  const complete = await db
    .prepare(
      "SELECT runId,runFrom,runThrough,syncedThrough,lastImportedAt FROM gmailConnections WHERE userId='alice'",
    )
    .first();
  expect(complete).toMatchObject({ runId: null, runFrom: null, runThrough: null });
  expect(Number(complete!.lastImportedAt)).toBeGreaterThan(Number(paused!.syncedThrough));
  expect(
    requests.filter(
      ({ url }) => url.pathname.endsWith("/first") && url.searchParams.get("format") === "full",
    ),
  ).toHaveLength(1);
  expect(
    (await db.prepare("SELECT COUNT(*) AS n FROM transactions").first<{ n: number }>())!.n,
  ).toBe(3);
  requests.length = 0;
  await call("/gmail/import", "alice", {});
  await run(job);
  expect(requests.filter(({ url }) => url.searchParams.get("format") === "full")).toHaveLength(0);
});

test("reparsing failed receipts adds money without Alerts; a new receipt can still queue one", async () => {
  const month = jakartaDate(Date.now()).slice(0, 7);
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const receiptHtml = (month: string, amount: string) =>
    bcaQrisEmail.html
      .replace(
        "03 Sep 2025 08:09:10",
        `01 ${months[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)} 00:00:00`,
      )
      .replace("IDR 42,750.25", `IDR ${amount}`);
  const job = await connect("alice", ["bca"], 365);
  expect(
    (
      await call("/push/subscribe", "alice", {
        endpoint: "https://push.fixture/device",
        p256dh: "fixture-p256dh",
        auth: "fixture-auth",
      })
    ).status,
  ).toBe(200);
  const repairedHtml = receiptHtml(month, "650,000.00");
  messages = Object.fromEntries(
    [-3, -2, -1].map((offset) => {
      const previous = shiftMonth(month, offset);
      return [
        previous,
        receipt({ receivedAt: monthStart(previous), html: receiptHtml(previous, "400,000.00") }),
      ];
    }),
  );
  messages.repaired = receipt({ html: repairedHtml.replace("00:00:00", "invalid-time") });
  expect(await run(job)).toEqual({ acked: 1, retried: 0 });
  const ledger = new Ledger(db, "alice");
  expect(await ledger.isParsed("repaired", address("alice"))).toBe(false);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM transactions").first("n")).toBe(3);
  expect(
    await db
      .prepare(
        "SELECT json_extract(parse, '$.status') AS status FROM inboundEmails WHERE gmailMessageId = 'repaired'",
      )
      .first("status"),
  ).toBe("failed");

  messages.repaired.html = repairedHtml;
  expect((await call("/gmail/import", "alice", {})).status).toBe(200);
  expect(await run(job)).toEqual({ acked: 1, retried: 0 });
  expect(await ledger.isParsed("repaired", address("alice"))).toBe(true);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM inboundEmails").first("n")).toBe(4);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM transactions").first("n")).toBe(4);
  expect((await ledger.month({ month })).spentMinor).toBe(65_000_000);
  expect(await ledger.alert(Date.now())).toMatchObject({
    spentMinor: 65_000_000,
    usualMinor: 40_000_000,
  });
  expect(await db.prepare("SELECT COUNT(*) AS n FROM monthAlerts").first("n")).toBe(0);
  expect(jobs.filter(({ kind }) => kind === "alert")).toEqual([]);

  messages.fresh = receipt({ html: repairedHtml });
  expect((await call("/gmail/import", "alice", {})).status).toBe(200);
  expect(await run(job)).toEqual({ acked: 1, retried: 0 });
  expect(await db.prepare("SELECT COUNT(*) AS n FROM transactions").first("n")).toBe(5);
  expect((await ledger.month({ month })).spentMinor).toBe(130_000_000);
  expect(await db.prepare("SELECT userId, month FROM monthAlerts").all()).toMatchObject({
    results: [{ userId: "alice", month }],
  });
  await expect
    .poll(() => jobs.filter(({ kind }) => kind === "alert"))
    .toEqual([{ kind: "alert", userId: "alice", month }]);
  expect(requests.filter(({ url }) => url.searchParams.get("format") === "full")).toHaveLength(6);
});

test("disconnect during a body fetch blocks its commit and stale jobs cannot read Gmail again", async () => {
  const job = await connect();
  messages = { receipt: receipt() };
  beforeBody = async () => {
    revokeFails = true;
    const result = await call("/gmail/disconnect", "alice", {});
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ disconnected: true, revoked: false });
  };
  await run(job);
  expect(
    (await db.prepare("SELECT COUNT(*) AS n FROM transactions").first<{ n: number }>())!.n,
  ).toBe(0);
  expect(await db.prepare("SELECT userId FROM gmailConnections").first()).toBeNull();
  requests.length = 0;
  await run(job);
  expect(requests).toEqual([]);
  expect((await call("/gmail", "alice")).status).toBe(200);
});

test("token ciphertext is bound to its user and connection; Cron recovers queued work without broadening filters", async () => {
  tokenExpired = true;
  const alice = await connect("alice");
  const bob = await connect("bob", ["grab"], 90);
  await expect
    .poll(
      () =>
        jobs.filter(
          (job) =>
            job.kind === "gmail" &&
            (job.connectionId === alice.connectionId || job.connectionId === bob.connectionId),
        ).length,
    )
    .toBe(2);
  jobs.length = 0;
  await runtime.dispatchFetch("https://worker.fixture/__cron");
  await expect
    .poll(
      () =>
        jobs.filter(
          (job) =>
            job.kind === "gmail" &&
            (job.connectionId === alice.connectionId || job.connectionId === bob.connectionId),
        ).length,
    )
    .toBe(2);
  const aliceTokens = await db
    .prepare("SELECT tokens FROM gmailConnections WHERE userId='alice'")
    .first<{ tokens: string }>();
  await db
    .prepare("UPDATE gmailConnections SET tokens=? WHERE userId='bob'")
    .bind(aliceTokens!.tokens)
    .run();
  await run(bob);
  expect(
    (await db.prepare("SELECT lastError FROM gmailConnections WHERE userId='bob'").first())!
      .lastError,
  ).toBe("reconnect");
  const before = requests.filter(({ url }) => url.pathname === "/token").length;
  await run(alice);
  expect(requests.filter(({ url }) => url.pathname === "/token").length).toBe(before + 1);
  expect(
    requests
      .filter(({ url }) => url.pathname.endsWith("/messages"))
      .every(({ url }) => url.searchParams.get("q")!.includes("from:bca@bca.co.id")),
  ).toBe(true);
});

function otherReceipt(fields: Partial<(typeof messages)[string]> = {}) {
  return {
    from: "Private Display <receipts@dompet.example>",
    subject: walletReceipt.subject,
    html: walletReceipt.html,
    authentication:
      "mx.google.com; dkim=pass header.i=@vendor.example; dmarc=pass (p=REJECT) header.from=dompet.example",
    ...fields,
  };
}
const bodyRequests = () =>
  requests
    .filter(({ url }) => url.searchParams.get("format") === "full")
    .map(({ url }) => url.pathname.split("/").at(-1));
test("broader receipt search is opt-in, authenticated and filtered before body access", async () => {
  messages = { newWallet: otherReceipt() };
  await run(await connect("alice", ["bca", "klikbca", "apple", "grab"]));
  expect(bodyRequests()).toEqual([]);
  expect(
    requests.find(({ url }) => url.pathname.endsWith("/messages"))?.url.searchParams.get("q"),
  ).not.toContain('subject:"pembayaran"');
  requests.length = 0;
  const job = await connect("alice", ["bca", "klikbca", "apple", "grab", "receipts"]);
  messages = {
    archived: otherReceipt({ labels: [] }),
    marketing: otherReceipt({ subject: "Promo pembayaran berhasil" }),
    forwarded: otherReceipt({ subject: "Fwd: Your receipt from Apple.", labels: ["SENT"] }),
    bankLookalike: otherReceipt({ subject: "Internet Transaction Journal" }),
    unrelated: otherReceipt({ subject: "Your new device login" }),
    spoof: otherReceipt({
      authentication: "mx.google.com; dmarc=pass header.from=notdompet.example",
    }),
    unsigned: otherReceipt({ authentication: undefined }),
    draft: otherReceipt({ labels: ["DRAFT"] }),
    declined: otherReceipt({ subject: "Payment declined" }),
    oversized: otherReceipt({ size: 300_000 }),
  };
  await run(job);
  expect(bodyRequests()).toEqual(["archived"]);
  const query = requests
    .find(({ url }) => url.pathname.endsWith("/messages"))!
    .url.searchParams.get("q");
  expect(query).toContain('subject:"pembayaran"');
  expect(query).toContain('subject:"receipt"');
  expect(query).toContain("from:bca@bca.co.id");
  expect(
    requests
      .filter(({ url }) => url.searchParams.get("format") === "metadata")
      .every(({ url }) =>
        url.searchParams.getAll("metadataHeaders").includes("Authentication-Results"),
      ),
  ).toBe(true);
  expect(await db.prepare('SELECT "from",subject FROM inboundEmails').all()).toMatchObject({
    results: [{ from: walletReceipt.from, subject: "Transaction receipt" }],
  });
  expect(
    await db.prepare("SELECT counterparty,amountMinor,parserId FROM transactions").first(),
  ).toEqual({
    counterparty: "Toko Awan & Bulan",
    amountMinor: 4950000,
    parserId: "transaction-receipt",
  });
  expect(
    JSON.stringify((await db.prepare("SELECT * FROM inboundEmails").all()).results),
  ).not.toMatch(/PRIVATE|FIKTIF-0123/i);
  expect(await new Ledger(db, "bob").recentEmails()).toEqual([]);
});

test("a generic candidate cannot change identity between metadata and body or persist an unrelated message", async () => {
  const job = await connect("alice", ["receipts"]);
  messages = {
    swapped: otherReceipt(),
    ambiguous: otherReceipt({ html: "<p>Private footer</p><p>Total: Rp 100.000</p>" }),
    failed: otherReceipt({
      html: walletReceipt.html.replace("Pembayaran berhasil", "Pembayaran gagal"),
    }),
    badAuth: otherReceipt({
      authentication:
        "mx.google.com; dkim=pass header.i=@dompet.example; dmarc=fail header.from=dompet.example",
    }),
    self: otherReceipt({ labels: ["SENT"] }),
  };
  beforeBody = async () => {
    messages.swapped.receivedAt = Date.now() - 30000;
  };
  await run(job);
  expect(bodyRequests()).toEqual(["swapped", "ambiguous", "failed"]);
  expect(await new Ledger(db, "alice").recentEmails()).toEqual([]);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM transactions").first("n")).toBe(0);
});

test("a receipt copy deduplicates by sender and reference, a refund and incoming transfer retain separate meanings", async () => {
  const job = await connect("alice", ["receipts"]);
  const receivedAt = Date.now() - 1000;
  messages = {
    purchase: otherReceipt(),
    duplicate: otherReceipt(),
    refund: otherReceipt({
      subject: "Refund completed",
      html: walletReceipt.html
        .replace("Pembayaran berhasil", "Refund completed")
        .replace("49.500,00", "4.500,00"),
    }),
    incoming: otherReceipt({
      subject: incomingReceipt.subject,
      html: incomingReceipt.html.replace("</div>", "</div><p>Tanggal: 18 Oktober 2026</p>"),
      authentication: "mx.google.com; dkim=pass header.i=@dompet.example",
      receivedAt,
    }),
  };
  await run(job);
  const ledger = new Ledger(db, "alice");
  const data = (await ledger.dashboard("2026-10", "2026-10-20")).data;
  expect(data.spentMinor).toBe(4500000);
  expect(data.transactions).toHaveLength(3);
  expect(data.transactions.find((t) => t.incoming)).toMatchObject({
    counterparty: "Jamie Sample",
    amountMinor: 125000000,
    direction: "credit",
  });
  expect(await ledger.spending("2026-10-01", "2026-10-21")).toMatchObject({
    count: 2,
    spentMinor: 4500000,
    refundsMinor: 450000,
    paymentsMinor: 4950000,
  });
  requests.length = 0;
  await call("/gmail/import", "alice", {});
  await run(job);
  expect(bodyRequests()).toEqual([]);
});

function unusualReceipt(id = 1) {
  return otherReceipt({
    subject: "QRIS payment confirmed - private order",
    html: `<div>PRIVATE NAME 081234567890</div><p>Outlet • Fiksi ${id}</p>
      <p>Service fee | Rp500</p><p>Net charged • Rp${id}2.345</p>
      <p>Available balance | Rp777.000</p>
      <p>Payment ID: SAMPLE-100${id}</p><p>Transaction date: 18 October 2026</p>
      <p>alice@example.com</p>`,
  });
}
const modelCalls = () => requests.filter(({ url }) => url.hostname === "ai.sumopod.com");
async function permission() {
  const result = (await (await call("/gmail")).json()) as {
    connection: { receiptAi: { revision: string; enabled: boolean } };
  };
  return result.connection.receiptAi;
}
async function changePermission(shareMaskedLayout: boolean, revision?: string, user = "alice") {
  return call("/gmail/receipt-ai", user, {
    shareMaskedLayout,
    revision: revision ?? (await permission()).revision,
  });
}
test("AI permission binds to this Owner and connection, starts off and never substitutes for Gmail scope", async () => {
  const restricted = await connect("alice", ["bca"]);
  expect((await changePermission(true, restricted.connectionId)).status).toBe(409);
  const job = await connect("alice", ["receipts"]);
  messages = { unusual: unusualReceipt() };
  await run(job);
  expect(modelCalls()).toHaveLength(0);
  expect(await db.prepare("SELECT * FROM transactions").first()).toBeNull();
  const off = await permission();
  expect(off.enabled).toBe(false);
  expect((await changePermission(true, off.revision, "bob")).status).toBe(503);
  expect(
    (await call("/gmail/receipt-ai", "alice", { revision: off.revision, shareMaskedLayout: "yes" }))
      .status,
  ).toBe(400);
  expect((await changePermission(true, off.revision)).status).toBe(200);
  expect((await changePermission(true, off.revision)).status).toBe(409);
  const on = await permission();
  expect(on.enabled).toBe(true);
  await connect("alice", ["receipts"]);
  expect((await permission()).enabled).toBe(false);
  expect((await changePermission(true, on.revision)).status).toBe(409);
});
test("private values stay local and two matching committed examples teach a layout", async () => {
  const job = await connect("alice", ["receipts"]);
  messages = {
    known: otherReceipt(),
    one: unusualReceipt(1),
    two: unusualReceipt(2),
    three: unusualReceipt(3),
    copy: unusualReceipt(1),
  };
  expect((await changePermission(true)).status).toBe(200);
  await run(job);
  expect(modelCalls()).toHaveLength(2);
  const { body, headers, url } = modelCalls()[0];
  expect(url.pathname).toBe("/v1/chat/completions");
  expect(headers.get("authorization")).toBe("Bearer fictional-key");
  expect(JSON.parse(body)).not.toHaveProperty("tools");
  expect(JSON.parse(JSON.parse(body).messages[1].content)).toEqual({
    heading: "qris payment confirmed",
    rows: [
      "outlet party#0",
      "service fee amount#0",
      "net charged amount#1",
      "available balance amount#2",
      "reference",
      "date",
    ],
  });
  expect(body).not.toMatch(
    /alice|dompet|private order|fiksi|081234|345|777|SAMPLE-|2026|fixture-key/i,
  );
  expect(
    (
      await db
        .prepare(
          "SELECT amountMinor,counterparty,reference FROM transactions WHERE parserId='receipt-layout' ORDER BY amountMinor",
        )
        .all()
    ).results,
  ).toEqual(
    [1, 2, 3].map((id) => ({
      amountMinor: Number(id + "234500"),
      counterparty: "Fiksi " + id,
      reference: "receipt:receipts@dompet.example:payment:SAMPLE-100" + id,
    })),
  );
  expect(
    await db
      .prepare("SELECT count(*) AS n FROM inboundEmails WHERE subject!='Transaction receipt'")
      .first("n"),
  ).toBe(0);
  expect(
    JSON.stringify((await db.prepare("SELECT * FROM receiptAttempts").all()).results),
  ).not.toMatch(/fiksi|dompet|SAMPLE-|private order|alice@/i);
  await call("/gmail/import", "alice", {});
  await run(job);
  expect(modelCalls()).toHaveLength(2);
  expect((await changePermission(false)).status).toBe(200);
  expect(await db.prepare("SELECT * FROM receiptAttempts").first()).toBeNull();
  expect(await db.prepare("SELECT COUNT(*) AS n FROM transactions").first("n")).toBe(4);
});
test("revocation before the provider call or during generation invalidates that import", async () => {
  const job = await connect("alice", ["receipts"]);
  messages = { one: unusualReceipt() };
  await changePermission(true);
  beforeBody = async () => {
    await changePermission(false);
  };
  await run(job);
  expect(modelCalls()).toHaveLength(0);
  await changePermission(true);
  beforeReply = async () => {
    await changePermission(false);
  };
  await run(job);
  expect(modelCalls()).toHaveLength(1);
  expect((await permission()).enabled).toBe(false);
  expect(await db.prepare("SELECT * FROM inboundEmails").first()).toBeNull();
  expect(await db.prepare("SELECT * FROM receiptAttempts").first()).toBeNull();
  expect(await db.prepare("SELECT * FROM transactions").first()).toBeNull();
});
test.each([
  null,
  "null",
  "broken",
  '{"amount":0,"party":0,"kind":"payment"}',
  '{"amount":1,"party":0,"kind":"refund"}',
  '{"amount":1,"party":0,"kind":"payment","counterparty":"fake"}',
])(
  "bad or unavailable model output %s never blocks local receipts or repeats on overlap",
  async (reply) => {
    const job = await connect("alice", ["receipts"]);
    await changePermission(true);
    modelReply = reply;
    messages = { one: unusualReceipt(), known: otherReceipt() };
    await run(job);
    await call("/gmail/import", "alice", {});
    await run(job);
    expect(modelCalls()).toHaveLength(1);
    expect((await db.prepare("SELECT parserId FROM transactions").all()).results).toEqual([
      { parserId: "transaction-receipt" },
    ]);
    expect((await db.prepare("SELECT gmailMessageId FROM inboundEmails").all()).results).toEqual([
      { gmailMessageId: "known" },
    ]);
  },
);

test("the daily AI budget never stalls ordinary imports and disconnect deletes attempt records", async () => {
  const job = await connect("alice", ["receipts"]);
  await changePermission(true);
  await db.batch(
    Array.from({ length: 40 }, (_, index) =>
      db
        .prepare(
          "INSERT INTO receiptAttempts(userId,messageHash,attemptedAt,layoutHash) VALUES('alice',?,?,?)",
        )
        .bind(String(index), Date.now(), "fixture"),
    ),
  );
  messages = { one: unusualReceipt(), known: otherReceipt() };
  await run(job);
  expect(modelCalls()).toHaveLength(0);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM transactions").first("n")).toBe(1);
  await db.prepare("UPDATE receiptAttempts SET attemptedAt=0 WHERE userId='alice'").run();
  await call("/gmail/import", "alice", {});
  await run(job);
  expect(modelCalls()).toHaveLength(1);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM transactions").first("n")).toBe(2);
  await call("/gmail/disconnect", "alice", {});
  expect(await db.prepare("SELECT * FROM receiptAttempts").first()).toBeNull();
});
test("a duplicate reference cannot train a pattern and learning is specific to a sender", async () => {
  const job = await connect("alice", ["receipts"]);
  await changePermission(true);
  messages = {
    one: unusualReceipt(),
    copy: unusualReceipt(),
    two: unusualReceipt(2),
    three: unusualReceipt(3),
    other: { ...unusualReceipt(4), from: "other@dompet.example" },
  };
  await run(job);
  expect(modelCalls()).toHaveLength(4);
  expect(await db.prepare("SELECT COUNT(selection) AS n FROM receiptAttempts").first("n")).toBe(3);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM transactions").first("n")).toBe(4);
});

test("a connection rotated by an older Worker cannot inherit an AI grant or accept its stale revision", async () => {
  await connect("alice", ["receipts"]);
  await changePermission(true);
  const on = await permission();
  const next = crypto.randomUUID();
  await db.prepare("UPDATE gmailConnections SET id=? WHERE userId='alice'").bind(next).run();
  expect(await permission()).toMatchObject({ enabled: false, revision: next });
  expect((await changePermission(true, on.revision)).status).toBe(409);
  expect((await changePermission(true, next)).status).toBe(200);
});

test("opening two stale tabs claims one incremental sync while idle Cron waits an hour", async () => {
  const job = await connect();
  await run(job);
  await expect.poll(() => jobs.length).toBe(1);
  jobs.length = 0;
  expect(await (await call("/gmail/sync", "alice", {})).json()).toEqual({ queued: false });
  const previous = Date.now() - 6 * 60_000;
  await db
    .prepare("UPDATE gmailConnections SET lastImportedAt=?,syncedThrough=? WHERE userId='alice'")
    .bind(previous, previous)
    .run();
  await runtime.dispatchFetch("https://worker.fixture/__cron");
  const results = await Promise.all(
    [1, 2].map(async () => (await call("/gmail/sync", "alice", {})).json()),
  );
  expect(results).toEqual(expect.arrayContaining([{ queued: true }, { queued: false }]));
  expect(
    await db.prepare("SELECT runFrom FROM gmailConnections WHERE userId='alice'").first("runFrom"),
  ).toBe(previous - 600000);
  await expect.poll(() => jobs).toEqual([job]);
  await run(job);
  expect(await (await call("/gmail/sync", "bob", {})).json()).toEqual({ queued: false });
});
