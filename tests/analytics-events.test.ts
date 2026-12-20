// @vitest-environment node
import { builtinModules } from "node:module";
import { build } from "esbuild";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { groupBatch } from "../domain/ai";
import { payeeKey } from "../domain/payee";
import { applyMigrations } from "../scripts/local-schema.mjs";

const origin = "https://api.fud.fixture";
const issuer = "https://auth.fud.fixture";
const appIssuer = "https://api.workos.com/user_management/client_fud";
const patient = { timeout: 5000 };
const alice = "user_alice_private";
const bob = "user_bob_private";

let runtime: Miniflare;
let silent: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
let privateKey: CryptoKey;
let script: string;
const posthog: { event: string; distinct_id: string; properties: Record<string, unknown> }[] = [];
const posthogBodies: string[] = [];
const silentCalls: string[] = [];

const bindings = {
  WORKOS_CLIENT_ID: "client_fud",
  WORKOS_ISSUER: appIssuer,
  WORKOS_AUTHKIT_ORIGIN: issuer,
  MCP_RESOURCE_URL: `${origin}/mcp`,
  APP_ORIGIN: "https://fud.fixture",
  REPORT_LINK_SECRET: "fixture-report-secret-0123456789abcdef",
};

function boot(extra: Record<string, string>, onCall: (request: Request) => Response | undefined) {
  return new Miniflare({
    modules: true,
    script,
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    r2Buckets: ["REPORTS"],
    bindings: { ...bindings, ...extra },
    outboundService: async (request: Request) => onCall(request) ?? Response.json({ keys: [jwk] }),
  });
}
let jwk: Record<string, unknown>;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  privateKey = pair.privateKey;
  jwk = { ...(await exportJWK(pair.publicKey)), kid: "fixture", alg: "RS256", use: "sig" };
  const bundle = await build({
    entryPoints: ["worker/index.ts"],
    bundle: true,
    write: false,
    conditions: ["workerd"],
    platform: "neutral",
    mainFields: ["module", "main"],
    format: "esm",
    external: ["node:*", ...builtinModules],
    banner: {
      js: 'import { createRequire } from "node:module"; const require = createRequire("/");',
    },
  });
  script = bundle.outputFiles[0].text;
  runtime = new Miniflare({
    modules: true,
    script,
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    r2Buckets: ["REPORTS"],
    bindings: {
      ...bindings,
      POSTHOG_KEY: "phc_fixture",
      POSTHOG_HOST: "https://posthog.fixture",
      ANALYTICS_ID_SECRET: "fixture-analytics-secret",
    },
    outboundService: async (request: Request) => {
      if (new URL(request.url).hostname === "posthog.fixture") {
        const body = await request.text();
        posthogBodies.push(body);
        posthog.push(...z.object({ batch: z.array(z.any()) }).parse(JSON.parse(body)).batch);
        return new Response("{}");
      }
      return Response.json({ keys: [jwk] });
    },
  });
  silent = boot({}, (request) => {
    silentCalls.push(request.url);
    return new URL(request.url).hostname === "posthog.fixture" ? new Response("{}") : undefined;
  });
  db = await runtime.getD1Database("DB");
  await applyMigrations(db);
  await applyMigrations(await silent.getD1Database("DB"));
}, 30_000);

afterAll(async () => {
  await runtime?.dispose();
  await silent?.dispose();
});

beforeEach(async () => {
  for (const table of [
    "transactions",
    "ingestionSources",
    "groupChangeBatches",
    "mcpGrants",
    "ownerGroupVersions",
    "inboundEmails",
    "payees",
    "pushSubscriptions",
    "ownerAnalytics",
  ])
    await db.prepare(`DELETE FROM ${table}`).run();
  posthog.length = 0;
  posthogBodies.length = 0;
  silentCalls.length = 0;
});

async function token(user: string, app: boolean) {
  return new SignJWT({
    client_id: app ? "client_fud" : "client_ai",
    sid: app ? "session" : `consent-${user}`,
    ...(app ? {} : { scope: "fud:read fud:write" }),
  })
    .setProtectedHeader({ alg: "RS256", kid: "fixture" })
    .setSubject(user)
    .setIssuer(app ? appIssuer : issuer)
    .setAudience(`${origin}/mcp`)
    .setExpirationTime("5m")
    .sign(privateKey);
}

async function app(path: string, body?: object, user = alice, target = runtime) {
  return target.dispatchFetch(`${origin}/${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${await token(user, true)}`,
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

async function tool(name: string, args: object, user = alice) {
  const response = await runtime.dispatchFetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${await token(user, false)}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-11-25",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const text = await response.text();
  const line = text.split("\n").find((entry) => entry.startsWith("data: "));
  return JSON.parse(line ? line.slice(6) : text);
}
const data = (value: unknown) =>
  z
    .object({ result: z.object({ structuredContent: z.object({ data: z.unknown() }) }) })
    .parse(value).result.structuredContent.data;

// Events leave after the response. A second Owner's event marks the end of the queue.
async function names(...expected: string[]) {
  await vi.waitFor(() => expect(posthog.map(({ event }) => event)).toEqual(expected), patient);
}
// Sends a second Owner's event and returns whatever arrived before it.
async function drain() {
  const before = posthog.length;
  expect((await app("event", { name: "signed_in" }, bob)).status).toBe(200);
  await vi.waitFor(() => expect(posthog.length).toBe(before + 1), patient);
  await new Promise((resolve) => setTimeout(resolve, 150));
  return posthog.splice(0).slice(0, -1);
}

async function seed(id: string) {
  await db.batch([
    db
      .prepare(
        `INSERT INTO inboundEmails (userId,_id,_creationTime,gmailMessageId,mailbox,"from",subject,receivedAt,parse) VALUES (?, ?, 0, ?, 'mailbox', 'sender', 'subject', 0, '{"status":"unrecognized"}')`,
      )
      .bind(alice, `email-${id}`, `gmail-${id}`),
    db
      .prepare(
        "INSERT INTO transactions (userId,_id,_creationTime,emailId,amountMinor,currency,direction,counterparty,payeeKey,occurredAt,parserId,reference) VALUES (?, ?, 0, ?, 10000, 'IDR', 'debit', 'Studio Ω', ?, ?, 'fixture', ?)",
      )
      .bind(alice, id, `email-${id}`, payeeKey("Studio Ω"), Date.now(), `ref-${id}`),
  ]);
}

test("/event accepts a known screen and rejects every unknown value", async () => {
  for (const body of [
    { name: "screen_viewed", screen: "elsewhere" },
    { name: "screen_viewed", screen: "home", amount: 150000 },
    { name: "screen_viewed" },
    { name: "payment_added", source: "manual", via: "app" },
    { name: "payment_deleted", by: "owner" },
    { name: "free_text", text: "Warung Sari Rp 150.000" },
  ])
    expect((await app("event", body)).status).toBe(400);
  expect(posthog).toEqual([]);

  expect((await app("event", { name: "screen_viewed", screen: "trends" })).status).toBe(200);
  await names("screen_viewed");
  expect(posthog[0].properties).toMatchObject({ screen: "trends" });
});

test("what leaves names no one: a keyed hash, no user id, no email", async () => {
  await app("event", { name: "screen_viewed", screen: "home" });
  await names("screen_viewed");
  expect(posthog[0].distinct_id).toMatch(/^[0-9a-f]{64}$/);
  expect(posthog[0].properties).toMatchObject({ $ip: null, $geoip_disable: true });
  for (const body of posthogBodies) expect(body).not.toMatch(/alice|user_|@/);
});

test("an Owner who turned analytics off produces no sends and others still do", async () => {
  expect(await (await app("analytics")).json()).toEqual({ enabled: true });
  expect((await app("analytics", { enabled: false })).status).toBe(200);
  expect(await (await app("analytics")).json()).toEqual({ enabled: false });
  await app("event", { name: "screen_viewed", screen: "settings" });
  await app("push/subscribe", {
    endpoint: "https://push.example/endpoint",
    p256dh: "p",
    auth: "a",
  });
  // The next Owner's event is the canary: when it arrives, the first Owner's would have too.
  await app("event", { name: "screen_viewed", screen: "emails" }, bob);
  await names("screen_viewed");
  expect(posthog[0].properties).toMatchObject({ screen: "emails" });

  posthog.length = 0;
  await app("analytics", { enabled: true });
  await app("event", { name: "screen_viewed", screen: "payee" });
  await names("screen_viewed");
});

test("without PostHog settings no request leaves", async () => {
  expect(
    (await app("event", { name: "screen_viewed", screen: "home" }, alice, silent)).status,
  ).toBe(200);
  await app(
    "push/subscribe",
    { endpoint: "https://push.example/e", p256dh: "p", auth: "a" },
    alice,
    silent,
  );
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(silentCalls.filter((url) => url.includes("posthog"))).toEqual([]);
});

test("repeating a delete reports one payment_deleted", async () => {
  await seed("tx-1");
  await seed("tx-2");
  expect((await app("transaction/delete", { id: "tx-1" })).status).toBe(200);
  expect((await app("transaction/delete", { id: "tx-1" })).status).toBe(200);
  await names("payment_deleted");
  expect(posthog[0].properties).toMatchObject({ by: "owner" });

  posthog.length = 0;
  await tool("list_groups", {});
  await names("ai_client_connected");
  posthog.length = 0;
  await tool("delete_transaction", { id: "tx-2" });
  await tool("delete_transaction", { id: "tx-2" });
  await vi.waitFor(
    () => expect(posthog.filter(({ event }) => event === "payment_deleted")).toHaveLength(1),
    patient,
  );
  expect(posthog.find(({ event }) => event === "payment_deleted")?.properties).toMatchObject({
    by: "ai",
  });
});

test("a new AI client reports once, and a returning one reports nothing", async () => {
  await tool("list_groups", {});
  await names("ai_client_connected");
  expect(posthog[0].properties).toMatchObject({ access: "write" });
  posthog.length = 0;
  await tool("list_groups", {});
  await tool("list_groups", {});
  expect(await drain()).toEqual([]);
});

test("a committed draft reports payment_added once, even on retry", async () => {
  await tool("list_groups", {});
  const draft = z.object({ draft: z.object({ id: z.string() }) }).parse(
    data(
      await tool("draft_transaction", {
        kind: "manual",
        amountMinor: 4_500_000,
        counterparty: "Warung Sari",
        occurredDate: new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10),
      }),
    ),
  ).draft.id;
  await names("ai_client_connected");
  posthog.length = 0;
  await tool("commit_draft", { id: draft });
  await tool("commit_draft", { id: draft });
  await names("payment_added");
  expect(posthog[0].properties).toMatchObject({ source: "manual", via: "ai" });
  for (const body of posthogBodies) expect(body).not.toMatch(/Warung|4500000|45000/);
});

test("grouping reports owner and AI choices, not retries or undo", async () => {
  await seed("tx-1");
  await app("payee-group", { counterparty: "Studio Ω", group: "subscriptions" });
  await app("payee-group", { counterparty: "Studio Ω", group: "subscriptions" });
  await names("payee_grouped");
  expect(posthog[0].properties).toMatchObject({ by: "owner" });
  posthog.length = 0;

  await tool("list_groups", {});
  await names("ai_client_connected");
  posthog.length = 0;
  const { groupVersion } = z
    .object({ groupVersion: z.number() })
    .parse(data(await tool("list_groups", {})));
  const batch = groupBatch.parse(
    data(
      await tool("prepare_group_changes", {
        expectedGroupVersion: groupVersion,
        changes: [{ payeeKey: "STUDIO Ω", from: "subscriptions", to: "entertainment" }],
      }),
    ),
  );
  await tool("apply_group_changes", { id: batch.id });
  await tool("apply_group_changes", { id: batch.id });
  await names("payee_grouped");
  expect(posthog[0].properties).toMatchObject({ by: "ai" });

  posthog.length = 0;
  await app("ai/undo", { id: batch.id });
  expect(await drain()).toEqual([]);
});

test("exporting a report counts once per export", async () => {
  await tool("list_groups", {});
  await names("ai_client_connected");
  posthog.length = 0;
  await tool("export_report", { period: "monthly", format: "json" });
  await names("report_exported");
  expect(posthog[0].properties).toMatchObject({ via: "ai" });
});

test("alerts report only what the Owner turned on or off", async () => {
  const device = { endpoint: "https://push.example/device", p256dh: "p", auth: "a" };
  await app("push/subscribe", device);
  await app("push/unsubscribe", { endpoint: device.endpoint });
  await app("push/unsubscribe", { endpoint: device.endpoint });
  await names("alerts_turned_on", "alerts_turned_off");

  posthog.length = 0;
  await app("push/subscribe", device);
  await vi.waitFor(() => expect(posthog).toHaveLength(1), patient);
  posthog.length = 0;
  // Sign-out removes the registration with this marker.
  await app("push/unsubscribe?release=1", { endpoint: device.endpoint });
  expect(await drain()).toEqual([]);
});
