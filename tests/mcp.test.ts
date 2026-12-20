// @vitest-environment node
import { applyMigrations } from "../scripts/local-schema.mjs";
import { checkHome } from "../worker/home-check";
import { defaultPolicy } from "../domain/spendingPolicy";
import { updatePolicy } from "../worker/spending-policy";
import { builtinModules } from "node:module";
import { build } from "esbuild";
import { unzipSync } from "fflate";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { z } from "zod";
import { groupBatch } from "../domain/ai";
import { Ledger } from "../worker/ledger";
import { payeeKey } from "../domain/payee";

let runtime: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
let privateKey: CryptoKey;
const origin = "https://api.fud.fixture";
const issuer = "https://auth.fud.fixture";
const appIssuer = "https://api.workos.com/user_management/client_fud";
const reportSecret = "fixture-report-secret-0123456789abcdef";
const calls: string[] = [];

beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  privateKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "fixture", alg: "RS256", use: "sig" };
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
  runtime = new Miniflare({
    modules: true,
    script: bundle.outputFiles[0].text,
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    r2Buckets: ["REPORTS"],
    bindings: {
      REPORT_LINK_SECRET: reportSecret,
      WORKOS_CLIENT_ID: "client_fud",
      WORKOS_ISSUER: appIssuer,
      WORKOS_AUTHKIT_ORIGIN: issuer,
      MCP_RESOURCE_URL: `${origin}/mcp`,
      APP_ORIGIN: "https://fud.fixture",
      GEMINI_API_KEY: "fixture-gemini-key",
    },
    outboundService: async (request: Request) => {
      calls.push(request.url);
      if (request.url.includes("generativelanguage.googleapis.com")) {
        // A test steers the extraction by uploading JSON bytes. Other bytes get the default.
        const sent = z
          .object({
            contents: z.array(
              z.object({
                parts: z.array(z.object({ inlineData: z.object({ data: z.string() }).optional() })),
              }),
            ),
          })
          .parse(await request.json());
        let override: Record<string, unknown> = {};
        try {
          override = z
            .record(z.string(), z.unknown())
            .parse(JSON.parse(atob(sent.contents[0].parts[1].inlineData?.data ?? "")));
        } catch {
          // Not JSON.
        }
        const defaults = {
          amount: 45000,
          currency: "IDR",
          direction: "debit",
          counterparty: "Kopi Kenangan",
          occurredDate: "2026-09-10",
          suggestedGroupId: "food",
          paymentMethod: "QRIS",
          notes: "Es kopi susu",
          reference: null,
        };
        const items = Array.isArray(override.transactions)
          ? override.transactions.map((item) => ({
              ...defaults,
              ...z.object({}).loose().parse(item),
            }))
          : [{ ...defaults, ...override }];
        return Response.json({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ transactions: items }) }] } }],
        });
      }
      return Response.json({ keys: [jwk] });
    },
  });
  db = await runtime.getD1Database("DB");
  await applyMigrations(db);
}, 30_000);
afterAll(async () => runtime?.dispose());
beforeEach(async () => {
  for (const table of [
    "transactions",
    "ingestionSources",
    "groupChangeBatches",
    "mcpGrants",
    "ownerGroupVersions",
    "inboundEmails",
    "payees",
    "ownerPreferences",
    "ownerSpendingRules",
    "mediaUploads",
  ])
    await db.prepare(`DELETE FROM ${table}`).run();
  const reports = await runtime.getR2Bucket("REPORTS");
  for (const { key } of (await reports.list()).objects) await reports.delete(key);
  await seed("alice", "Studio Ω", "tx-1", 10000, "2026-09-01");
  await seed("alice", "Studio Ω", "tx-2", 1000, "2026-09-02", "credit");
  await seed("alice", "Transfer", "tx-3", 999999, "2026-09-03");
  await seed("bob", "Bob private", "bob-tx", 888888, "2026-09-03");
  await new Ledger(db, "alice").setPayeeGroup({ counterparty: "Transfer", group: "own" });
  calls.length = 0;
});

async function seed(
  user: string,
  name: string,
  id: string,
  amount: number,
  date: string,
  direction = "debit",
) {
  await db.batch([
    db
      .prepare(
        `INSERT INTO inboundEmails (userId,_id,_creationTime,gmailMessageId,mailbox,"from",subject,receivedAt,parse) VALUES (?, ?, 0, ?, 'private-mailbox', 'private-sender', 'private-subject', 0, '{"status":"unrecognized"}')`,
      )
      .bind(user, `email-${id}`, `gmail-${id}`),
    db
      .prepare(
        "INSERT INTO transactions (userId,_id,_creationTime,emailId,amountMinor,currency,direction,counterparty,payeeKey,occurredAt,parserId,reference) VALUES (?, ?, 0, ?, ?, 'IDR', ?, ?, ?, ?, 'fixture', ?)",
      )
      .bind(
        user,
        id,
        `email-${id}`,
        amount,
        direction,
        name,
        payeeKey(name),
        Date.parse(`${date}T00:00:00+07:00`),
        `private-ref-${id}`,
      ),
  ]);
}
async function token(
  user = "alice",
  options: {
    app?: boolean;
    audience?: string;
    expired?: boolean;
    client?: string;
    sid?: boolean;
    scope?: string;
  } = {},
) {
  return new SignJWT({
    client_id: options.client ?? (options.app ? "client_fud" : "client_ai"),
    ...(options.sid === false ? {} : { sid: options.app ? "session" : `consent-${user}` }),
    ...(options.scope ? { scope: options.scope } : {}),
  })
    .setProtectedHeader({ alg: "RS256", kid: "fixture" })
    .setSubject(user)
    .setIssuer(options.app ? appIssuer : issuer)
    .setAudience(options.audience ?? `${origin}/mcp`)
    .setExpirationTime(options.expired ? "0s" : "5m")
    .sign(privateKey);
}
async function rpc(
  method: string,
  params: object,
  bearer: string,
  modern = false,
): Promise<unknown> {
  const response = await runtime.dispatchFetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${bearer}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": modern ? "2026-07-28" : "2025-11-25",
      ...(modern
        ? {
            "Mcp-Method": method,
            ...("name" in params && typeof params.name === "string"
              ? { "Mcp-Name": params.name }
              : {}),
          }
        : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        ...(modern
          ? {
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": { name: "fixture", version: "1" },
                "io.modelcontextprotocol/clientCapabilities": {},
              },
            }
          : {}),
      },
    }),
  });
  const text = await response.text();
  const message = response.headers.get("content-type")?.includes("text/event-stream")
    ? (text
        .split("\n")
        .find((line) => line.startsWith("data: "))
        ?.slice(6) ?? text)
    : text;
  const value: unknown = JSON.parse(message);
  return value;
}
const tool = (name: string, args: object, bearer: string, modern = false) =>
  rpc("tools/call", { name, arguments: args }, bearer, modern);
const data = (value: unknown) =>
  z
    .object({ result: z.object({ structuredContent: z.object({ data: z.unknown() }) }) })
    .parse(value).result.structuredContent.data;
async function app(path: string, body?: object, user = "alice") {
  return runtime.dispatchFetch(`${origin}/${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${await token(user, { app: true })}`,
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
async function enable(user = "alice") {
  const bearer = await token(user);
  await rpc("tools/list", {}, bearer);
  expect(
    (await app("ai/access", { consentId: `consent-${user}`, access: "write" }, user)).status,
  ).toBe(200);
  return bearer;
}
async function prepare(bearer: string, to: string | null = "subscriptions") {
  const { groupVersion } = z
    .object({ groupVersion: z.number() })
    .parse(data(await tool("list_groups", {}, bearer)));
  return groupBatch.parse(
    data(
      await tool(
        "prepare_group_changes",
        { expectedGroupVersion: groupVersion, changes: [{ payeeKey: "STUDIO Ω", from: null, to }] },
        bearer,
      ),
    ),
  );
}

test("MCP rejects session/M2M/wrong-resource tokens, foreign Origins, unbounded inputs and unsafe discovery", async () => {
  const metadata = await runtime.dispatchFetch(
    `${origin}/.well-known/oauth-protected-resource/mcp`,
  );
  expect(await metadata.json()).toMatchObject({
    resource: `${origin}/mcp`,
    authorization_servers: [issuer],
  });
  const missing = await runtime.dispatchFetch(`${origin}/mcp`, { method: "POST" });
  expect(missing.status).toBe(401);
  expect(missing.headers.get("WWW-Authenticate")).toContain("resource_metadata=");
  for (const bearer of [
    await token("alice", { app: true }),
    await token("alice", { audience: "https://other.fixture/mcp" }),
    await token("alice", { sid: false }),
    await token("alice", { expired: true }),
    "not-a-token",
  ]) {
    expect(
      (
        await runtime.dispatchFetch(`${origin}/mcp`, {
          method: "POST",
          headers: { Authorization: `Bearer ${bearer}` },
        })
      ).status,
    ).toBe(401);
  }
  const bearer = await token();
  expect(
    (
      await runtime.dispatchFetch(`${origin}/mcp`, {
        method: "POST",
        headers: { Origin: "https://evil.fixture", Authorization: `Bearer ${bearer}` },
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await runtime.dispatchFetch(`${origin}/mcp`, {
        method: "POST",
        headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
        body: "x".repeat(17000),
      })
    ).status,
  ).toBe(413);
  expect(
    (
      await runtime.dispatchFetch(`${origin}/ai`, {
        headers: { Authorization: `Bearer ${bearer}` },
      })
    ).status,
  ).toBe(401);
  expect(await tool("list_payees", { userId: "bob" }, bearer)).toMatchObject({
    result: { isError: true },
  });
  expect(
    await tool("list_transactions", { from: "2020-01-01", before: "2026-01-01" }, bearer),
  ).toMatchObject({ result: { isError: true } });
});

test("standard and legacy MCP reads isolate Owners, preserve Unicode cursors and omit private email fields", async () => {
  const bearer = await token();
  expect(
    await rpc(
      "initialize",
      {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "fixture", version: "1" },
      },
      bearer,
    ),
  ).toMatchObject({ result: { serverInfo: { name: "fud" } } });
  expect(await rpc("server/discover", {}, bearer, true)).toMatchObject({
    result: {
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "fud" } },
      supportedVersions: ["2026-07-28"],
    },
  });
  const first = data(await tool("list_payees", { limit: 1 }, bearer));
  const cursor = z.object({ nextCursor: z.string() }).parse(first).nextCursor;
  expect(first).toMatchObject({
    items: [{ payeeKey: "STUDIO Ω", groupId: null, spentMinor: 9000 }],
  });
  expect(data(await tool("list_payees", { limit: 1, cursor }, bearer))).toMatchObject({
    items: [{ payeeKey: "TRANSFER", groupId: "own", spentMinor: 0 }],
    nextCursor: null,
  });
  expect(await tool("list_payees", { cursor }, await token("bob"))).toMatchObject({
    result: { isError: true },
  });
  const transactions = data(
    await tool(
      "list_transactions",
      { from: "2026-09-01", before: "2026-09-03", limit: 1 },
      bearer,
      true,
    ),
  );
  expect(transactions).toMatchObject({
    items: [{ id: "tx-2", amountMinor: 1000, direction: "credit" }],
  });
  const txCursor = z.object({ nextCursor: z.string() }).parse(transactions).nextCursor;
  expect(
    data(
      await tool(
        "list_transactions",
        { from: "2026-09-01", before: "2026-09-03", limit: 1, cursor: txCursor },
        bearer,
      ),
    ),
  ).toMatchObject({ items: [{ id: "tx-1" }], nextCursor: null });
  expect(data(await tool("get_month", { month: "2026-09" }, bearer))).toMatchObject({
    spentMinor: 9000,
  });
  expect(JSON.stringify([first, transactions])).not.toMatch(
    /private-|gmail-|emailId|reference|bob-tx|userId/,
  );
  expect(calls.every((url) => url.includes("/jwks"))).toBe(true);
});

test("AI category batches require write access, retain history/future scope, undo, and never replay over later edits", async () => {
  const bearer = await token();
  const version = z
    .object({ groupVersion: z.number() })
    .parse(data(await tool("list_groups", {}, bearer))).groupVersion;
  expect(
    await tool(
      "prepare_group_changes",
      {
        expectedGroupVersion: version,
        changes: [{ payeeKey: "STUDIO Ω", from: null, to: "subscriptions" }],
      },
      bearer,
    ),
  ).toMatchObject({ result: { isError: true } });
  await enable();
  expect(
    await tool(
      "prepare_group_changes",
      {
        expectedGroupVersion: version,
        changes: [{ payeeKey: "TRANSFER", from: "own", to: "other" }],
      },
      bearer,
    ),
  ).toMatchObject({ result: { isError: true } });
  const batch = await prepare(bearer);
  expect((await new Ledger(db, "alice").payee("STUDIO Ω", "2026-10-25")).group).toBeNull();
  const applied = groupBatch.parse(
    data(await tool("apply_group_changes", { id: batch.id }, bearer)),
  );
  expect(applied.status).toBe("applied");
  expect((await new Ledger(db, "alice").payee("STUDIO Ω", "2026-10-25")).group).toBe(
    "subscriptions",
  );
  await seed("alice", "Studio Ω", "tx-future", 500, "2026-10-25");
  expect(
    data(await tool("list_transactions", { from: "2026-10-25", before: "2026-10-26" }, bearer)),
  ).toMatchObject({ items: [{ groupId: "subscriptions" }] });
  expect(data(await tool("get_month", { month: "2026-09" }, bearer))).toMatchObject({
    spentMinor: 9000,
  });
  expect((await app("ai/undo", { id: batch.id })).status).toBe(200);
  expect((await new Ledger(db, "alice").payee("STUDIO Ω", "2026-10-25")).group).toBeNull();
  expect(data(await tool("apply_group_changes", { id: batch.id }, bearer))).toMatchObject({
    status: "applied",
    appliedVersion: applied.appliedVersion,
  });
  expect((await new Ledger(db, "alice").payee("STUDIO Ω", "2026-10-25")).group).toBeNull();
  const pending = await prepare(bearer);
  await new Ledger(db, "alice").setPayeeGroup({ counterparty: "Studio Ω", group: "personal" });
  expect(await tool("apply_group_changes", { id: pending.id }, bearer)).toMatchObject({
    result: { isError: true },
  });
  expect((await new Ledger(db, "alice").payee("STUDIO Ω", "2026-10-25")).group).toBe("personal");
  expect(await tool("apply_group_changes", { id: batch.id }, await token("bob"))).toMatchObject({
    result: { isError: true },
  });
  const state = await (await app("ai")).json();
  expect(state).toMatchObject({
    batches: expect.arrayContaining([expect.objectContaining({ id: batch.id, status: "applied" })]),
  });
});

test("revocation, access generations, expiration and database failure cannot partly apply a category batch", async () => {
  const bearer = await enable();
  const pending = await prepare(bearer);
  expect((await app("ai/access", { consentId: "consent-alice", access: "revoked" })).status).toBe(
    200,
  );
  expect(
    (
      await runtime.dispatchFetch(`${origin}/mcp`, {
        method: "POST",
        headers: { Authorization: `Bearer ${await token()}` },
      })
    ).status,
  ).toBe(403);
  expect((await app("ai/access", { consentId: "consent-alice", access: "write" })).status).toBe(
    200,
  );
  expect(await tool("apply_group_changes", { id: pending.id }, bearer)).toMatchObject({
    result: { isError: true },
  });
  const expired = await prepare(bearer);
  await db
    .prepare("UPDATE groupChangeBatches SET expiresAt = 0 WHERE userId = 'alice' AND id = ?")
    .bind(expired.id)
    .run();
  expect(await tool("apply_group_changes", { id: expired.id }, bearer)).toMatchObject({
    result: { isError: true },
  });
  await seed("alice", "Another shop", "another", 500, "2026-09-04");
  const { groupVersion } = z
    .object({ groupVersion: z.number() })
    .parse(data(await tool("list_groups", {}, bearer)));
  const failing = groupBatch.parse(
    data(
      await tool(
        "prepare_group_changes",
        {
          expectedGroupVersion: groupVersion,
          changes: [
            { payeeKey: "ANOTHER SHOP", from: null, to: "shopping" },
            { payeeKey: "STUDIO Ω", from: null, to: "subscriptions" },
          ],
        },
        bearer,
      ),
    ),
  );
  await db
    .prepare(
      "CREATE TRIGGER reject_fixture_group BEFORE INSERT ON payees WHEN NEW.name = 'STUDIO Ω' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END",
    )
    .run();
  try {
    expect(await tool("apply_group_changes", { id: failing.id }, bearer)).toMatchObject({
      result: { isError: true },
    });
    expect((await new Ledger(db, "alice").payee("STUDIO Ω", "2026-10-25")).group).toBeNull();
    expect((await new Ledger(db, "alice").payee("ANOTHER SHOP", "2026-10-25")).group).toBeNull();
    expect(
      await db
        .prepare("SELECT status FROM groupChangeBatches WHERE userId = 'alice' AND id = ?")
        .bind(failing.id)
        .first(),
    ).toEqual({ status: "pending" });
  } finally {
    await db.prepare("DROP TRIGGER reject_fixture_group").run();
  }
});

const range = { from: "2026-09-01", before: "2026-09-04" };

test("MCP daily totals use Jakarta days, skip transfers and foreign currencies, and never expose merchants", async () => {
  const bearer = await token();
  await seed("alice", "Kopi Untrusted", "tx-4", 2400, "2026-09-03");
  await seed("alice", "Foreign", "tx-5", 111111, "2026-09-01");
  await db
    .prepare("UPDATE transactions SET currency = 'USD' WHERE userId = ? AND _id = ?")
    .bind("alice", "tx-5")
    .run();
  await seed("alice", "Tomorrow", "tx-6", 3000, range.before);
  const match = { payeeKey: "KOPI UNTRUSTED", groupId: null, effectiveGroupId: "food" };
  for (const [method, args] of [
    ["list_payees", {}],
    ["list_transactions", range],
  ] as const)
    expect(data(await tool(method, args, bearer))).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining(match)]),
    });
  const result = data(await tool("get_spending_summary", range, bearer));
  expect(result).toMatchObject({
    ...range,
    count: 3,
    spentMinor: 11400,
    refundsMinor: 1000,
    paymentsMinor: 12400,
    days: [
      { date: "2026-09-01", spentMinor: 10000 },
      { date: "2026-09-02", spentMinor: -1000 },
      { date: "2026-09-03", spentMinor: 2400 },
    ],
    groups: [
      { group: null, spentMinor: 9000 },
      { group: "food", spentMinor: 2400 },
    ],
  });
  expect(JSON.stringify(result)).not.toMatch(/studio|transfer|foreign|kopi|private-|bob|tx-/i);
  expect(data(await tool("get_spending_summary", range, await token("bob")))).toMatchObject({
    spentMinor: 888888,
  });
  for (const invalid of [
    { ...range, userId: "bob" },
    { ...range, from: "2026-02-30" },
    { ...range, before: range.from },
    { ...range, before: "2099-01-01" },
  ])
    expect(await tool("get_spending_summary", invalid, bearer)).toMatchObject({
      result: { isError: true },
    });
});

test("adjacent periods use the same Owner-scoped comparison", async () => {
  const args = { through: "2026-09-02", days: 1 };
  const bearer = await token();
  const comparison = data(await tool("compare_spending", args, bearer));
  expect(comparison).toMatchObject({
    current: {
      from: "2026-09-02",
      before: "2026-09-03",
      spentMinor: -1000,
      refundsMinor: 1000,
      count: 1,
    },
    previous: { from: "2026-09-01", before: "2026-09-02", spentMinor: 10000, count: 1 },
    deltaMinor: -11000,
    changes: [{ group: null, deltaMinor: -11000 }],
  });
  expect(JSON.stringify(comparison)).not.toMatch(/studio|transfer|alice|bob|private-|tx-/i);
  expect(data(await tool("compare_spending", args, await token("bob")))).toMatchObject({
    deltaMinor: null,
    changes: [],
  });
  for (const bad of [
    { ...args, days: 0 },
    { ...args, days: 32 },
    { ...args, days: 1.5 },
    { ...args, owner: "bob" },
    { ...args, through: "2099-01-01" },
    { ...args, through: "2026-02-30" },
  ]) {
    expect(await tool("compare_spending", bad, bearer)).toMatchObject({
      result: { isError: true },
    });
  }
});

test("comparison rules need a separate grant, stay private and reject stale writes", async () => {
  const bearer = await enable();
  const read = async (key = bearer) => data(await tool("get_spending_rules", {}, key));
  const rules = { ...defaultPolicy, abovePercent: 25, alertPercent: 75 };
  const update = (expectedRevision: number, value: typeof rules | null = rules) =>
    tool("set_spending_rules", { expectedRevision, rules: value }, bearer);
  const denied = { result: { isError: true } };
  expect(await read()).toEqual({ revision: 0, rules: defaultPolicy, canEdit: false });
  expect(await update(0)).toMatchObject(denied);
  const grant = { consentId: "consent-alice", access: "read", allowRules: true, generation: 1 };
  expect((await app("ai/access", grant)).status).toBe(200);
  expect((await app("ai/access", grant)).status).toBe(409);
  expect(await update(0, { ...rules, alertPercent: 20 })).toMatchObject(denied);
  expect(await update(0, { ...rules, alertPercent: 201 })).toMatchObject(denied);
  expect(await update(0, { ...rules, usualIdr: -1 })).toMatchObject(denied);
  expect(data(await update(0))).toEqual({ rules, revision: 1 });
  expect(await update(0, null)).toMatchObject(denied);
  expect(await read()).toEqual({ revision: 1, rules, canEdit: true });
  expect(await read(await token("bob"))).toEqual({
    revision: 0,
    rules: defaultPolicy,
    canEdit: false,
  });
  expect(data(await tool("get_month", { month: "2026-09" }, bearer))).toMatchObject({ rules });
  expect(await (await app("dashboard?month=2026-09&today=2026-09-03")).json()).toMatchObject({
    data: { rules },
  });
  expect(
    await tool(
      "prepare_group_changes",
      { expectedGroupVersion: 1, changes: [{ payeeKey: "STUDIO Ω", from: null, to: "food" }] },
      bearer,
    ),
  ).toMatchObject(denied);
  expect(data(await update(1, null))).toEqual({ rules: defaultPolicy, revision: 2 });
  await app("ai/access", { ...grant, access: "revoked", generation: 2 });
  await app("ai/access", { ...grant, generation: 3 });
  await expect(
    updatePolicy(
      db,
      { userId: "alice", consentId: grant.consentId, clientId: "client_ai" },
      2,
      2,
      rules,
    ),
  ).rejects.toMatchObject({ status: 409 });
  expect(await read()).toMatchObject({ revision: 2, rules: defaultPolicy });
  expect(data(await update(2))).toEqual({ revision: 3, rules });
  await app("ai/access", { ...grant, access: "revoked", generation: 4 });
  expect(await (await app("ai")).json()).toMatchObject({ policy: { revision: 3, rules } });
  expect((await app("ai/reset-rules", { expectedRevision: 3 }, "bob")).status).toBe(409);
  expect((await app("ai/reset-rules", { expectedRevision: 2 })).status).toBe(409);
  expect((await app("ai/reset-rules", { expectedRevision: 3 })).status).toBe(200);
  expect(await (await app("ai")).json()).toMatchObject({
    policy: { revision: 4, rules: defaultPolicy },
    policyHistory: [
      { revision: 4, action: "reset", consentId: null, previous: rules, rules: defaultPolicy },
      { revision: 3, action: "set", consentId: grant.consentId, previous: defaultPolicy, rules },
      { revision: 2, action: "reset", consentId: grant.consentId, previous: rules },
      { revision: 1, action: "set", consentId: grant.consentId, previous: defaultPolicy },
    ],
  });
  expect((await app("ai/undo-rules", { expectedRevision: 4 }, "bob")).status).toBe(409);
  expect((await app("ai/undo-rules", { expectedRevision: 4, rules })).status).toBe(400);
  expect((await app("ai/undo-rules", { expectedRevision: 4 })).status).toBe(200);
  expect((await app("ai/undo-rules", { expectedRevision: 4 })).status).toBe(409);
  expect(await (await app("ai")).json()).toMatchObject({
    policy: { revision: 5, rules },
    policyHistory: expect.arrayContaining([
      expect.objectContaining({
        revision: 5,
        action: "undo",
        consentId: null,
        previous: defaultPolicy,
        rules,
      }),
    ]),
  });
  expect(await (await app("dashboard?month=2026-09&today=2026-09-03")).json()).toMatchObject({
    data: { rules },
  });
});

test("category context exposes only unresolved non-transfer payees and allowed groups", async () => {
  const ledger = new Ledger(db, "alice");
  await ledger.savePreferences({ groups: ["food", "subscriptions", "own"] });
  await seed("alice", "Kopi Square", "coffee", 100, "2026-09-01");
  const context = data(await tool("get_category_context", {}, await token()));
  expect(context).toMatchObject({
    items: [{ payeeKey: "STUDIO Ω", hint: null }],
    allowed: expect.arrayContaining([
      expect.objectContaining({ id: "food" }),
      expect.objectContaining({ id: "bills" }),
      expect.objectContaining({ id: "subscriptions" }),
    ]),
  });
  expect(JSON.stringify(context)).not.toMatch(/TRANSFER|KOPI|private|spentMinor|amountMinor|own/i);
  expect((await ledger.payees()).has("STUDIO Ω")).toBe(false);
  expect((await ledger.payee("STUDIO Ω", "2026-09-03")).automaticGroup).toBeUndefined();
});

test("web corrections undo across unrelated edits but reject reuse, changed-back Payees, and foreign Owners", async () => {
  const input = { counterparty: "Studio Ω", group: "own", onlyUnassigned: true };
  const save = async () =>
    z
      .object({ id: z.uuid(), saved: z.literal(true) })
      .parse(await (await app("payee-group", input)).json());
  const first = await save();
  expect((await app("ai/undo", { id: first.id }, "bob")).status).toBe(404);
  expect((await app("payee-group", { ...input, group: "people" })).status).toBe(409);
  const ledger = new Ledger(db, "alice");
  await ledger.setPayeeGroup({ counterparty: "Transfer", group: "people" });
  expect((await app("ai/undo", { id: first.id })).status).toBe(200);
  expect((await app("ai/undo", { id: first.id })).status).toBe(409);
  expect(await ledger.payees()).toEqual(new Map([["TRANSFER", "people"]]));
  const second = await save();
  await ledger.setPayeeGroup({ counterparty: "Studio Ω", group: "food" });
  await ledger.setPayeeGroup({ counterparty: "Studio Ω", group: "own" });
  expect((await app("ai/undo", { id: second.id })).status).toBe(409);
  expect((await ledger.payees()).get("STUDIO Ω")).toBe("own");
});

test("undo rejects an entire MCP batch after one recipient changes", async () => {
  const bearer = await enable();
  await seed("alice", "Other Studio", "tx-other", 100, "2026-09-01");
  const batch = groupBatch.parse(
    data(
      await tool(
        "prepare_group_changes",
        {
          expectedGroupVersion: 1,
          changes: ["STUDIO Ω", "OTHER STUDIO"].map((payeeKey) => ({
            payeeKey,
            from: null,
            to: "subscriptions",
          })),
        },
        bearer,
      ),
    ),
  );
  expect(data(await tool("apply_group_changes", { id: batch.id }, bearer))).toMatchObject({
    status: "applied",
  });
  const ledger = new Ledger(db, "alice");
  await ledger.setPayeeGroup({ counterparty: "Other Studio", group: "bills" });
  expect(await tool("undo_group_changes", { id: batch.id }, bearer)).toMatchObject({
    result: { isError: true },
  });
  expect((await ledger.payees()).get("STUDIO Ω")).toBe("subscriptions");
  expect((await ledger.payees()).get("OTHER STUDIO")).toBe("bills");
});

test("the first rules change can be undone to defaults without exposing its source to MCP", async () => {
  const bearer = await enable();
  await app("ai/access", {
    consentId: "consent-alice",
    access: "read",
    allowRules: true,
    generation: 1,
  });
  const rules = { ...defaultPolicy, alertPercent: 200 };
  expect(data(await tool("set_spending_rules", { expectedRevision: 0, rules }, bearer))).toEqual({
    revision: 1,
    rules,
  });
  expect((await app("ai/undo-rules", { expectedRevision: 1 })).status).toBe(200);
  expect(data(await tool("get_spending_rules", {}, bearer))).toEqual({
    revision: 2,
    rules: defaultPolicy,
    canEdit: true,
  });
  expect(await (await app("ai", undefined, "bob")).json()).toMatchObject({ policyHistory: [] });
});

test("explicit transfers stay out of merchant classification, even when a Payee also has an ordinary payment", async () => {
  await db
    .prepare("UPDATE transactions SET bankTransfer=1 WHERE userId=? AND _id=?")
    .bind("alice", "tx-1")
    .run();
  expect(data(await tool("get_category_context", {}, await token()))).toMatchObject({ items: [] });
});

test("income appears in transaction history without reducing merchant spending or becoming a refund", async () => {
  await db
    .prepare("UPDATE transactions SET receivedMoney=1 WHERE userId=? AND _id=?")
    .bind("alice", "tx-2")
    .run();
  const bearer = await token();
  expect(
    data(await tool("list_transactions", { ...range, payeeKey: "STUDIO Ω" }, bearer)),
  ).toMatchObject({
    items: [
      { direction: "credit", incoming: true, countsInSpent: false },
      { direction: "debit", countsInSpent: true },
    ],
  });
  expect(data(await tool("list_payees", {}, bearer))).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({ payeeKey: "STUDIO Ω", spentMinor: 10000 }),
    ]),
  });
  expect(data(await tool("get_spending_summary", range, bearer))).toMatchObject({
    spentMinor: 10000,
    refundsMinor: 0,
  });
  expect(data(await tool("get_category_context", {}, bearer))).toMatchObject({ items: [] });
});

test("Home only returns visible fields, checks Owner/day revisions and never contacts the provider", async () => {
  const path = "home?today=2026-09-03";
  const result = await app(path);
  expect(result.status).toBe(200);
  expect(result.headers.get("Cache-Control")).toContain("no-store");
  const home = (await result.json()) as { revision: string; data: { transactions: unknown[] } };
  expect(home.data).toMatchObject({ spentMinor: 9000, transfer: null });
  expect(home.data.transactions).toHaveLength(3);
  expect(JSON.stringify(home)).not.toMatch(
    /emailId|parserId|"reference"|trends|Bob private|private-mailbox/,
  );
  const check = "&revision=" + encodeURIComponent(home.revision);
  expect(await (await app(path + check)).text()).toBe('{"unchanged":true}');
  expect(await (await app(path + check, undefined, "bob")).json()).toMatchObject({
    data: { spentMinor: 888888 },
  });
  expect(await (await app("home?today=2026-09-04" + check)).json()).toMatchObject({
    today: "2026-09-04",
  });
  const id = await new Ledger(db, "alice").setPayeeGroup({
    counterparty: "Studio Ω",
    group: "own",
  });
  expect(await (await app(path + check)).json()).toMatchObject({ data: { spentMinor: 0 } });
  expect((await app("ai/undo", { id })).status).toBe(200);
  expect(await (await app(path + check)).json()).toMatchObject({ data: { spentMinor: 9000 } });
  const history = await (await app("history?today=2026-09-03")).text();
  expect(JSON.parse(history)).toHaveLength(3);
  expect(history).not.toMatch(/emailId|parserId|reference/);
});

test("scheduled integrity checks find a missing day, repair only that Owner and record aggregate counts", async () => {
  await db
    .prepare("DELETE FROM ownerDailySpending WHERE userId='alice' AND date='2026-09-03'")
    .run();
  const now = Date.now();
  await db
    .prepare("UPDATE ownerHomeState SET checkedAt=?,checkedDay=NULL WHERE userId!='alice'")
    .bind(now)
    .run();
  const before = await db.prepare("SELECT revision FROM ownerHomeState WHERE userId='bob'").first();
  await checkHome(db, now);
  expect(
    await db
      .prepare(
        "SELECT txCount,spentMinor FROM ownerDailySpending WHERE userId='alice' AND date='2026-09-03'",
      )
      .first(),
  ).toEqual({ txCount: 1, spentMinor: 0 });
  expect(
    await db.prepare("SELECT revision FROM ownerHomeState WHERE userId='bob'").first(),
  ).toEqual(before);
  expect(
    await db
      .prepare("SELECT SUM(checks) AS checks, SUM(repairs) AS repairs FROM homeChecks")
      .first(),
  ).toEqual({ checks: 1, repairs: 1 });
});

test("Path A one-tap OAuth onboarding initializes sensible defaults, ingests voice/CSV drafts, exports reports, and honors Settings revocation", async () => {
  const metadata = await runtime.dispatchFetch(
    `${origin}/.well-known/oauth-protected-resource/mcp`,
  );
  expect(await metadata.json()).toMatchObject({
    resource: `${origin}/mcp`,
    authorization_servers: [issuer],
    scopes_supported: ["fud:read", "fud:write"],
  });

  const dadBearer = await token("dad", { scope: "fud:read fud:write" });
  const status = data(await tool("get_account_status", {}, dadBearer));
  expect(status).toMatchObject({
    initialized: true,
    onboarded: false,
    gmailConnected: false,
    access: "write",
    allowRules: false,
    pendingDrafts: 0,
    mediaUploadUrl: `${origin}/mcp/media`,
    spendingRules: defaultPolicy,
    preferences: { onboarded: false },
  });

  expect(
    (
      await runtime.dispatchFetch(`${origin}/mcp/media`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await token("dad", { app: true })}`,
          "Content-Type": "audio/ogg",
        },
        body: new Uint8Array([1, 2, 3]),
      })
    ).status,
  ).toBe(401);

  const readOnlyBearer = await token("alice");
  const geminiCallsBefore = calls.filter((url) => url.includes("generativelanguage")).length;
  expect(
    (
      await runtime.dispatchFetch(`${origin}/mcp/media`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${readOnlyBearer}`,
          "Content-Type": "audio/ogg",
        },
        body: new Uint8Array([1, 2, 3]),
      })
    ).status,
  ).toBe(403);
  expect(calls.filter((url) => url.includes("generativelanguage")).length).toBe(geminiCallsBefore);

  const upload = await runtime.dispatchFetch(`${origin}/mcp/media`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${dadBearer}`,
      "Content-Type": "audio/ogg; codecs=opus",
      "X-Fud-Date": "2026-09-10",
    },
    body: new Uint8Array([79, 103, 103, 83]),
  });
  expect(upload.status).toBe(201);
  const uploaded = z
    .object({
      drafts: z
        .array(
          z.object({
            draft: z.object({
              id: z.string().uuid(),
              kind: z.literal("voice"),
              amountMinor: z.literal(4_500_000),
              counterparty: z.literal("Kopi Kenangan"),
              suggestedGroupId: z.literal("food"),
            }),
            duplicates: z.array(z.unknown()),
          }),
        )
        .length(1),
      skipped: z.tuple([]),
    })
    .parse(await upload.json());
  const [{ draft: uploadedDraft }] = uploaded.drafts;

  const committed = data(
    await tool(
      "commit_draft",
      { id: uploadedDraft.id, groupId: "food", confirmDate: true },
      dadBearer,
    ),
  );
  expect(committed).toMatchObject({
    alreadyCommitted: false,
    draft: { status: "committed" },
  });

  expect(
    data(await tool("suggest_payee_group", { counterparty: "Indomaret Kemang" }, dadBearer)),
  ).toEqual({
    payeeKey: "INDOMARET KEMANG",
    groupId: "groceries",
    source: "deterministic",
    confidence: 1,
  });

  const csv = "Tanggal,Keterangan,Debit\n2026-09-11,Indomaret Kemang,132.400";
  const preview = data(await tool("import_csv_preview", { csv }, dadBearer));
  expect(preview).toMatchObject({
    rows: [
      { counterparty: "Indomaret Kemang", amountMinor: 13_240_000, occurredDate: "2026-09-11" },
    ],
  });
  const imported = z
    .object({
      created: z.literal(1),
      drafts: z.array(z.object({ draft: z.object({ id: z.string().uuid() }) })),
    })
    .parse(data(await tool("import_csv_drafts", { csv }, dadBearer)));
  await tool(
    "commit_draft",
    { id: imported.drafts[0].draft.id, groupId: "groceries", confirmDate: true },
    dadBearer,
  );

  const inline = z
    .object({ label: z.string(), summaryText: z.string(), report: z.object({ from: z.string() }) })
    .parse(
      data(
        await tool(
          "export_report",
          { period: "weekly", date: "2026-09-10", format: "json" },
          dadBearer,
        ),
      ),
    );
  expect(inline).toMatchObject({ label: "Mingguan, 7–13 September 2026" });
  expect(inline.report.from).toBe("2026-09-07");
  expect(inline.summaryText).toContain("Rp 177.400");
  expect(inline.summaryText).toContain("Kopi Kenangan");
  expect(inline.summaryText).toContain("Indomaret Kemang");
  expect(inline.summaryText).not.toContain("Big Payment");

  expect((await app("ai/access", { consentId: "consent-dad", access: "read" }, "dad")).status).toBe(
    200,
  );
  expect(
    await tool(
      "draft_transaction",
      {
        kind: "manual",
        amountMinor: 1_000_000,
        counterparty: "Test",
        occurredDate: "2026-09-12",
      },
      await token("dad", { scope: "fud:read fud:write" }),
    ),
  ).toMatchObject({ result: { isError: true } });
});

const reportFile = z.object({
  format: z.string(),
  filename: z.string(),
  contentType: z.string(),
  url: z.string().startsWith(`${origin}/reports/`),
  expiresAt: z.string(),
});
const reportResult = z.object({
  period: z.string(),
  from: z.string(),
  through: z.string(),
  label: z.string(),
  summaryText: z.string(),
  file: reportFile,
});
const download = (url: string, headers: Record<string, string> = {}) =>
  runtime.dispatchFetch(url, { headers });

test("export_report stores a file and returns a link that needs no Authorization header", async () => {
  const bearer = await enable();
  const result = reportResult.parse(
    data(await tool("export_report", { period: "weekly", date: "2026-09-02" }, bearer)),
  );
  expect(result).toMatchObject({
    period: "weekly",
    from: "2026-08-31",
    through: "2026-09-06",
    label: "Mingguan, 31 Agustus – 6 September 2026",
    file: {
      format: "pdf",
      filename: "fud-laporan-mingguan-2026-08-31.pdf",
      contentType: "application/pdf",
    },
  });
  expect(result.summaryText).toContain("*Daftar transaksi (3)*");
  expect(result.summaryText).toContain("Studio Ω");
  expect(result.summaryText).not.toContain("Bob private");
  expect(result.summaryText).toContain("Rekening sendiri");
  expect(Date.parse(result.file.expiresAt) - Date.now()).toBeGreaterThan(6.9 * 86_400_000);

  const response = await download(result.file.url);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/pdf");
  expect(response.headers.get("content-disposition")).toBe(
    'attachment; filename="fud-laporan-mingguan-2026-08-31.pdf"',
  );
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("%PDF");

  const bucket = await runtime.getR2Bucket("REPORTS");
  const [stored] = (await bucket.list({ prefix: "alice/", include: ["customMetadata"] })).objects;
  expect(stored.key).toMatch(/^alice\/[\w-]{36}\/fud-laporan-mingguan-2026-08-31\.pdf$/);
  expect(stored.customMetadata).toMatchObject({
    period: "weekly",
    from: "2026-08-31",
    through: "2026-09-06",
    format: "pdf",
  });
});

test("export_report builds xlsx and csv files in the same way", async () => {
  const bearer = await enable();
  const xlsx = reportResult.parse(
    data(
      await tool(
        "export_report",
        { period: "monthly", date: "2026-09-15", format: "xlsx" },
        bearer,
      ),
    ),
  );
  expect(xlsx.file.filename).toBe("fud-laporan-bulanan-2026-09-01.xlsx");
  const sheets = unzipSync(new Uint8Array(await (await download(xlsx.file.url)).arrayBuffer()));
  expect(Object.keys(sheets)).toContain("xl/worksheets/sheet3.xml");
  const csv = reportResult.parse(
    data(
      await tool(
        "export_report",
        { period: "biweekly", date: "2026-09-02", format: "csv" },
        bearer,
      ),
    ),
  );
  expect(csv.file.filename).toBe("fud-laporan-dua-mingguan-2026-08-24.csv");
  const body = await (await download(csv.file.url)).text();
  expect(body).toContain("Studio Ω");
  expect(body).not.toContain("Bob private");
});

test("export_report ends a partial period at today and refuses a future date", async () => {
  const bearer = await enable();
  const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
  const result = data(await tool("export_report", { period: "monthly", format: "json" }, bearer));
  expect(result).toMatchObject({ through: today });
  expect(z.object({ label: z.string() }).parse(result).label).toContain(
    "Bulan ini (sampai hari ini)",
  );
  expect(
    await tool("export_report", { period: "weekly", date: "2999-01-01", format: "json" }, bearer),
  ).toMatchObject({ result: { isError: true } });
});

const failure = (value: unknown) =>
  z
    .object({
      result: z.object({
        isError: z.literal(true),
        content: z.array(z.object({ text: z.string() })),
      }),
    })
    .parse(value).result.content[0].text;
const jakartaToday = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
const daysAgo = (days: number) =>
  new Date(Date.parse(`${jakartaToday()}T00:00:00Z`) - days * 86_400_000)
    .toISOString()
    .slice(0, 10);

test("export_report takes a period or a date range, never both and never neither", async () => {
  const bearer = await enable();
  const listed = z
    .object({
      result: z.object({
        tools: z.array(
          z.object({ name: z.string(), inputSchema: z.record(z.string(), z.unknown()) }),
        ),
      }),
    })
    .parse(await rpc("tools/list", {}, bearer))
    .result.tools.find(({ name }) => name === "export_report")?.inputSchema;
  expect(listed).toMatchObject({
    type: "object",
    properties: { period: {}, date: {}, from: {}, through: {}, format: {} },
  });

  for (const accepted of [
    { period: "weekly" },
    { period: "monthly", date: "2026-09-15" },
    // The default `through` is the real today, so a fixed `from` would pass 366 days one day.
    { from: daysAgo(30) },
    { from: "2026-09-01", through: "2026-09-03" },
  ])
    expect(await tool("export_report", { ...accepted, format: "json" }, bearer)).not.toMatchObject({
      result: { isError: true },
    });
  for (const rejected of [
    {},
    { format: "json" },
    { period: "weekly", from: "2026-09-01" },
    { period: "weekly", through: "2026-09-03" },
    { from: "2026-09-01", date: "2026-09-02" },
    { through: "2026-09-03" },
  ])
    expect(
      await tool("export_report", { format: "json", ...rejected }, bearer),
      JSON.stringify(rejected),
    ).toMatchObject({
      result: { isError: true, content: [{ text: expect.stringContaining("Give either period") }] },
    });
  expect(await tool("export_report", { from: "2026-02-30", format: "json" }, bearer)).toMatchObject(
    { result: { isError: true, content: [{ text: expect.stringContaining("YYYY-MM-DD") }] } },
  );
});

test("export_report builds a custom range file with both dates in its name", async () => {
  const bearer = await enable();
  const result = reportResult.parse(
    data(
      await tool(
        "export_report",
        { from: "2026-09-01", through: "2026-09-03", format: "csv" },
        bearer,
      ),
    ),
  );
  expect(result).toMatchObject({
    period: "custom",
    from: "2026-09-01",
    through: "2026-09-03",
    label: "3 hari, 1–3 September 2026",
    file: { filename: "fud-laporan-3-hari-2026-09-01-sampai-2026-09-03.csv" },
  });
  const body = await (await download(result.file.url)).text();
  expect(body).toContain("Studio Ω");
  expect(body).not.toContain("Bob private");

  const [{ period, from, through }] = z
    .object({
      reports: z.array(z.object({ period: z.string(), from: z.string(), through: z.string() })),
    })
    .parse(data(await tool("list_reports", {}, bearer))).reports;
  expect({ period, from, through }).toEqual({
    period: "custom",
    from: "2026-09-01",
    through: "2026-09-03",
  });
});

test("export_report ends an open range at today and says what is wrong with a bad one", async () => {
  const bearer = await enable();
  const today = jakartaToday();
  const open = z
    .object({ period: z.string(), from: z.string(), through: z.string(), label: z.string() })
    .parse(data(await tool("export_report", { from: daysAgo(4), format: "json" }, bearer)));
  expect(open).toMatchObject({ period: "custom", from: daysAgo(4), through: today });
  expect(open.label).toMatch(/^5 hari, /);

  const call = async (args: object) =>
    failure(await tool("export_report", { format: "json", ...args }, bearer));
  expect(await call({ from: daysAgo(1), through: "2999-01-01" })).toContain(today);
  expect(await call({ from: "2026-09-03", through: "2026-09-01" })).toMatch(/after through/);
  expect(await call({ from: daysAgo(366) })).toMatch(/367 days.*at most 366/);
  expect(
    await tool("export_report", { from: daysAgo(365), format: "json" }, bearer),
  ).not.toMatchObject({ result: { isError: true } });
});

test("export_report json leaves the transactions out when the report would exceed the result limit", async () => {
  const bearer = await enable();
  const rows = Array.from({ length: 300 }, (_, i) => i);
  await db.batch(
    rows.flatMap((i) => [
      db
        .prepare(
          `INSERT INTO inboundEmails (userId,_id,_creationTime,gmailMessageId,mailbox,"from",subject,receivedAt,parse) VALUES ('alice', ?, 0, ?, 'm', 's', 's', 0, '{"status":"unrecognized"}')`,
        )
        .bind(`email-bulk-${i}`, `gmail-bulk-${i}`),
      db
        .prepare(
          "INSERT INTO transactions (userId,_id,_creationTime,emailId,amountMinor,currency,direction,counterparty,payeeKey,occurredAt,parserId) VALUES ('alice', ?, 0, ?, 1000, 'IDR', 'debit', ?, ?, ?, 'fixture')",
        )
        .bind(
          `bulk-${i}`,
          `email-bulk-${i}`,
          `Warung ${i}`,
          payeeKey(`Warung ${i}`),
          Date.parse("2026-09-10T00:00:00+07:00") + i,
        ),
    ]),
  );
  const large = z
    .object({
      summaryText: z.string(),
      note: z.string(),
      report: z.object({ idr: z.object({ count: z.number() }) }).passthrough(),
    })
    .parse(
      data(
        await tool(
          "export_report",
          { from: "2026-09-01", through: "2026-09-30", format: "json" },
          bearer,
        ),
      ),
    );
  expect(large.report.idr.count).toBe(302);
  expect(large.report).not.toHaveProperty("transactions");
  expect(large.note).toMatch(/303 transactions.*xlsx or csv/);
  expect(large.summaryText).toContain("+263 transaksi lainnya di file");

  const small = z
    .object({ report: z.object({ transactions: z.array(z.unknown()) }) })
    .parse(
      data(
        await tool(
          "export_report",
          { from: "2026-09-01", through: "2026-09-03", format: "json" },
          bearer,
        ),
      ),
    );
  expect(small.report.transactions).toHaveLength(3);
}, 30_000);

test("a report link stops working when the AI connection is revoked or changed", async () => {
  const bearer = await enable();
  const { file } = reportResult.parse(
    data(
      await tool("export_report", { period: "weekly", date: "2026-09-02", format: "csv" }, bearer),
    ),
  );
  expect((await download(file.url)).status).toBe(200);
  expect((await app("ai/access", { consentId: "consent-alice", access: "read" })).status).toBe(200);
  expect((await download(file.url)).status).toBe(404);
  const fresh = reportResult.parse(
    data(
      await tool("export_report", { period: "weekly", date: "2026-09-02", format: "csv" }, bearer),
    ),
  );
  expect((await download(fresh.file.url)).status).toBe(200);
  expect((await app("ai/access", { consentId: "consent-alice", access: "revoked" })).status).toBe(
    200,
  );
  expect((await download(fresh.file.url)).status).toBe(404);
});

const mediaLink = z.object({
  uploadUrl: z.string().regex(/^https:\/\/api\.fud\.fixture\/media\/[\w-]{43}$/),
  expiresAt: z.string(),
});
const voiceNote = (
  url: string,
  contentType = "audio/ogg; codecs=opus",
  body: Uint8Array = new Uint8Array([79, 103, 103, 83]),
) =>
  runtime.dispatchFetch(url, {
    method: "POST",
    headers: { "Content-Type": contentType, "X-Fud-Date": "2026-09-10" },
    body,
  });
const geminiCalls = () => calls.filter((url) => url.includes("generativelanguage")).length;

test("a WhatsApp voice note posted to a one-time link with no Authorization header becomes the Owner's draft", async () => {
  const bearer = await enable("dad");
  const link = mediaLink.parse(data(await tool("create_media_upload", {}, bearer)));
  const response = await voiceNote(link.uploadUrl);
  expect(response.status).toBe(201);
  const {
    drafts: [{ draft }],
  } = z
    .object({
      drafts: z
        .array(z.object({ draft: z.object({ id: z.string(), kind: z.literal("voice") }) }))
        .length(1),
    })
    .parse(await response.json());
  expect(data(await tool("list_drafts", {}, bearer))).toMatchObject({
    drafts: [{ id: draft.id, counterparty: "Kopi Kenangan" }],
  });

  const before = geminiCalls();
  expect((await voiceNote(link.uploadUrl)).status).toBe(404);
  expect(geminiCalls()).toBe(before);
  const stored = JSON.stringify((await db.prepare("SELECT * FROM mediaUploads").all()).results);
  expect(stored).not.toContain(link.uploadUrl.slice(-43));
});

test("a voice note naming three payments becomes three drafts in the Owner's list", async () => {
  const bearer = await enable("dad");
  const link = mediaLink.parse(data(await tool("create_media_upload", {}, bearer)));
  const spoken = {
    transactions: [
      { amount: 25000, counterparty: "Kopi" },
      { amount: 5000, counterparty: "Parkir" },
      { amount: 50000, counterparty: "Bensin" },
    ],
  };
  const response = await voiceNote(
    link.uploadUrl,
    "audio/ogg",
    new TextEncoder().encode(JSON.stringify(spoken)),
  );
  expect(response.status).toBe(201);
  const { drafts, skipped } = z
    .object({
      drafts: z.array(z.object({ draft: z.object({ id: z.string(), counterparty: z.string() }) })),
      skipped: z.array(z.unknown()),
    })
    .parse(await response.json());
  expect(drafts.map(({ draft }) => draft.counterparty)).toEqual(["Kopi", "Parkir", "Bensin"]);
  expect(skipped).toEqual([]);

  const listed = z
    .object({ drafts: z.array(z.object({ id: z.string(), counterparty: z.string() })) })
    .parse(data(await tool("list_drafts", {}, bearer)));
  expect(listed.drafts.map(({ id }) => id).sort()).toEqual(
    drafts.map(({ draft }) => draft.id).sort(),
  );
  expect(await tool("list_drafts", {}, await enable("bob"))).toMatchObject({
    result: { structuredContent: { data: { drafts: [] } } },
  });
});

test("a failed upload can retry the same link; expiry, access changes and read-only grants refuse it", async () => {
  const bearer = await enable();
  const link = mediaLink.parse(data(await tool("create_media_upload", {}, bearer)));
  expect((await voiceNote(link.uploadUrl, "application/zip")).status).toBe(415);
  expect((await voiceNote(link.uploadUrl)).status).toBe(201);

  const expired = mediaLink.parse(data(await tool("create_media_upload", {}, bearer)));
  await db.prepare("UPDATE mediaUploads SET expiresAt = 0 WHERE usedAt IS NULL").run();
  const changed = mediaLink.parse(data(await tool("create_media_upload", {}, bearer)));
  expect((await app("ai/access", { consentId: "consent-alice", access: "read" })).status).toBe(200);
  const before = geminiCalls();
  expect((await voiceNote(expired.uploadUrl)).status).toBe(404);
  expect((await voiceNote(changed.uploadUrl)).status).toBe(404);
  expect((await voiceNote(`${origin}/media/${"a".repeat(43)}`)).status).toBe(404);
  expect(geminiCalls()).toBe(before);

  expect(await tool("create_media_upload", {}, bearer)).toMatchObject({
    result: {
      isError: true,
      content: [{ text: "Enable write access for this AI connection in Fud Settings." }],
    },
  });
});

test("list_reports returns the Owner's own files, newest first, with fresh links", async () => {
  const bearer = await enable();
  const bob = await enable("bob");
  const first = reportResult.parse(
    data(await tool("export_report", { period: "weekly", date: "2026-09-02" }, bearer)),
  );
  await new Promise((resolve) => setTimeout(resolve, 15));
  const second = reportResult.parse(
    data(
      await tool(
        "export_report",
        { period: "monthly", date: "2026-09-02", format: "xlsx" },
        bearer,
      ),
    ),
  );
  await tool("export_report", { period: "weekly", date: "2026-09-03", format: "csv" }, bob);

  const listed = z
    .object({
      reports: z.array(
        z.object({ period: z.string(), from: z.string(), through: z.string(), file: reportFile }),
      ),
    })
    .parse(data(await tool("list_reports", {}, bearer)));
  expect(listed.reports.map(({ file }) => file.filename)).toEqual([
    second.file.filename,
    first.file.filename,
  ]);
  expect(listed.reports[0]).toMatchObject({ period: "monthly", from: "2026-09-01" });
  expect(listed.reports.every(({ file }) => file.url !== first.file.url)).toBe(true);
  for (const { file } of listed.reports) expect((await download(file.url)).status).toBe(200);
  expect(
    z
      .object({ reports: z.array(z.unknown()) })
      .parse(data(await tool("list_reports", { limit: 1 }, bearer))).reports,
  ).toHaveLength(1);
});

const draftResult = z.object({
  draft: z.object({
    id: z.string().uuid(),
    occurredAt: z.number(),
    occurredTime: z.string().nullable(),
  }),
  dateWarning: z
    .object({
      occurredDate: z.string(),
      today: z.string(),
      daysFromToday: z.number(),
      message: z.string(),
    })
    .nullable(),
});

async function upload(bearer: string, extraction: object) {
  const response = await runtime.dispatchFetch(`${origin}/mcp/media`, {
    method: "POST",
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "image/jpeg" },
    body: new TextEncoder().encode(JSON.stringify(extraction)),
  });
  expect(response.status).toBe(201);
  const {
    drafts: [first],
  } = z.object({ drafts: z.array(draftResult).length(1) }).parse(await response.json());
  return first;
}

test("an old receipt keeps its printed time, warns, and saves only after the Owner confirms the date", async () => {
  const bearer = await enable("dad");
  const receipt = await upload(bearer, {
    amount: 38000,
    counterparty: "Alfamart",
    occurredDate: "2024-07-18",
    occurredTime: "08:49",
    suggestedGroupId: null,
  });
  expect(receipt.draft).toMatchObject({
    occurredAt: Date.parse("2024-07-18T08:49:00+07:00"),
    occurredTime: "08:49",
  });
  expect(receipt.dateWarning).toMatchObject({ occurredDate: "2024-07-18" });
  expect(receipt.dateWarning?.message).toMatch(
    /^⚠️ Tanggal transaksi ini 18 Juli 2024, bukan hari ini \(\d{1,2} \w+ \d{4}\)\. Simpan di tanggal itu, atau pakai tanggal hari ini\?$/,
  );

  const refused = await tool("commit_draft", { id: receipt.draft.id }, bearer);
  expect(refused).toMatchObject({
    result: { isError: true, content: [{ text: receipt.dateWarning?.message }] },
  });
  expect(
    await db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE userId='dad'").first(),
  ).toEqual({ n: 0 });

  expect(
    data(await tool("commit_draft", { id: receipt.draft.id, confirmDate: true }, bearer)),
  ).toMatchObject({
    alreadyCommitted: false,
    draft: { status: "committed" },
  });
  expect(
    await db.prepare("SELECT occurredAt FROM transactions WHERE userId='dad'").first(),
  ).toEqual({ occurredAt: Date.parse("2024-07-18T08:49:00+07:00") });
});

test("the Owner can move an old receipt to today through update_draft and commit without confirmDate", async () => {
  const bearer = await enable("dad");
  const receipt = await upload(bearer, {
    amount: 38000,
    counterparty: "Alfamart",
    occurredDate: "2024-07-18",
  });
  expect(receipt.draft.occurredAt).toBe(Date.parse("2024-07-18T12:00:00+07:00"));
  const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

  const moved = draftResult.parse(
    data(await tool("update_draft", { id: receipt.draft.id, occurredDate: today }, bearer)),
  );
  expect(moved.dateWarning).toBeNull();
  expect(data(await tool("commit_draft", { id: receipt.draft.id }, bearer))).toMatchObject({
    draft: { status: "committed" },
  });
});

test("a receipt without a printed time dated today takes the time of the request; draft_transaction takes a stated time", async () => {
  const bearer = await enable("dad");
  const before = Date.now();
  const receipt = await upload(bearer, {
    amount: 38000,
    counterparty: "Alfamart",
    occurredDate: null,
  });
  expect(receipt.dateWarning).toBeNull();
  expect(receipt.draft.occurredTime).toBeNull();
  expect(receipt.draft.occurredAt).toBeGreaterThanOrEqual(before);
  expect(receipt.draft.occurredAt).toBeLessThanOrEqual(Date.now());

  const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
  const typed = draftResult.parse(
    data(
      await tool(
        "draft_transaction",
        {
          amountMinor: 1_000_000,
          counterparty: "Kopi",
          occurredDate: today,
          occurredTime: "07:00",
        },
        bearer,
      ),
    ),
  );
  expect(typed.draft.occurredAt).toBe(Date.parse(`${today}T07:00:00+07:00`));
  expect(typed.dateWarning).toBeNull();
});

const txCount = (user = "alice") =>
  db.prepare("SELECT COUNT(*) AS n FROM liveTransactions WHERE userId = ?").bind(user).first("n");
const marked = (id: string) =>
  db
    .prepare("SELECT deletedAt, deletedBy, deletedConsentId FROM transactions WHERE _id = ?")
    .bind(id)
    .first<{
      deletedAt: number | null;
      deletedBy: string | null;
      deletedConsentId: string | null;
    }>();
const unmarked = { deletedAt: null, deletedBy: null, deletedConsentId: null };
const dayRows = async () =>
  (
    await db
      .prepare(
        "SELECT date, spentMinor, txCount FROM ownerDailySpending WHERE userId = 'alice' ORDER BY date",
      )
      .all<{ date: string }>()
  ).results;

test("delete_transaction marks a Transaction that list_transactions returned with the AI consent, and says what it does", async () => {
  const bearer = await enable();
  const listed = z
    .object({ items: z.array(z.object({ id: z.string() })) })
    .parse(
      data(await tool("list_transactions", { from: "2026-09-01", before: "2026-10-01" }, bearer)),
    );
  expect(listed.items.map(({ id }) => id)).toContain("tx-1");
  const revision = (
    await db.prepare("SELECT revision FROM ownerHomeState WHERE userId = 'alice'").first<{
      revision: number;
    }>()
  )?.revision;

  expect(await tool("delete_transaction", { id: "tx-1" }, bearer)).toMatchObject({
    result: { structuredContent: { data: { deleted: true, id: "tx-1" } } },
  });
  expect(await marked("tx-1")).toEqual({
    deletedAt: expect.any(Number),
    deletedBy: "mcp",
    deletedConsentId: "consent-alice",
  });
  expect(await txCount()).toBe(2);
  expect(
    (
      await db.prepare("SELECT revision FROM ownerHomeState WHERE userId = 'alice'").first<{
        revision: number;
      }>()
    )?.revision,
  ).toBe(revision! + 1);
  expect(await tool("delete_transaction", { id: "tx-1" }, bearer)).toMatchObject({
    result: { structuredContent: { data: { deleted: true, id: "tx-1" } } },
  });
  expect(await tool("delete_transaction", { id: "no-such-id" }, bearer)).toMatchObject({
    result: { isError: true },
  });
  expect(await marked("tx-1")).toMatchObject({ deletedBy: "mcp" });

  const tools = z
    .object({
      result: z.object({
        tools: z.array(
          z.object({ name: z.string(), annotations: z.record(z.string(), z.unknown()) }),
        ),
      }),
    })
    .parse(await rpc("tools/list", {}, bearer)).result.tools;
  expect(tools.find(({ name }) => name === "delete_transaction")?.annotations).toMatchObject({
    readOnlyHint: false,
    destructiveHint: true,
  });
  const initialized = z.object({ result: z.object({ instructions: z.string() }) }).parse(
    await rpc(
      "initialize",
      {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "fixture", version: "1" },
      },
      bearer,
    ),
  ).result.instructions;
  expect(initialized).not.toMatch(/No .*transaction deletion are exposed/);
  expect(initialized).toMatch(/delete_transaction/);
});

test("every MCP read and report leaves a deleted Transaction out", async () => {
  const bearer = await enable();
  await seed("alice", "Kopi Kenangan", "tx-4", 4000, "2026-09-04");
  const range = { from: "2026-09-01", before: "2026-10-01" };
  const ids = async () =>
    z
      .object({ items: z.array(z.object({ id: z.string() })) })
      .parse(data(await tool("list_transactions", range, bearer)))
      .items.map(({ id }) => id);
  const payees = async () =>
    z
      .object({ items: z.array(z.object({ payeeKey: z.string(), transactions: z.number() })) })
      .parse(data(await tool("list_payees", {}, bearer)))
      .items.map(({ payeeKey, transactions }) => [payeeKey, transactions]);
  const report = async () =>
    reportResult.parse(
      data(await tool("export_report", { period: "monthly", date: "2026-09-15" }, bearer)),
    ).summaryText;
  expect(await ids()).toEqual(expect.arrayContaining(["tx-1", "tx-4"]));
  expect(await payees()).toContainEqual(["KOPI KENANGAN", 1]);
  expect(await report()).toContain("Kopi Kenangan");

  await tool("delete_transaction", { id: "tx-4" }, bearer);
  await tool("delete_transaction", { id: "tx-1" }, bearer);

  expect(await ids()).toEqual(["tx-3", "tx-2"]);
  expect(await payees()).toEqual([
    ["STUDIO Ω", 1],
    ["TRANSFER", 1],
  ]);
  expect(data(await tool("get_spending_summary", range, bearer))).toMatchObject({
    count: 1,
    spentMinor: -1000,
    paymentsMinor: 0,
  });
  expect(data(await tool("get_month", { month: "2026-09" }, bearer))).toMatchObject({
    spentMinor: -1000,
  });
  expect(JSON.stringify(data(await tool("get_trends", {}, bearer)))).not.toContain("10000");
  expect(
    data(await tool("compare_spending", { through: "2026-09-30", days: 30 }, bearer)),
  ).toMatchObject({ current: { count: 1 } });
  const text = await report();
  expect(text).not.toContain("Kopi Kenangan");
  expect(text).toContain("*Daftar transaksi (2)*");
  const preview = z
    .object({ items: z.array(z.object({ payeeKey: z.string() })) })
    .parse(data(await tool("list_payees", { groupId: null }, bearer)));
  expect(preview.items.map(({ payeeKey }) => payeeKey)).not.toContain("KOPI KENANGAN");
});

test("delete_transaction refuses a read grant, another Owner, a revoked grant and loose input, and leaves every row unmarked", async () => {
  const reader = await token();
  expect(await tool("delete_transaction", { id: "tx-1" }, reader)).toMatchObject({
    result: { isError: true },
  });
  expect(await txCount()).toBe(3);

  const bob = await enable("bob");
  expect(await tool("delete_transaction", { id: "tx-1" }, bob)).toMatchObject({
    result: { isError: true },
  });
  expect(await txCount()).toBe(3);
  expect(await txCount("bob")).toBe(1);
  expect(await marked("tx-1")).toEqual(unmarked);

  const alice = await enable();
  for (const args of [{}, { id: "" }, { id: "tx-1", userId: "bob" }]) {
    expect(JSON.stringify(await tool("delete_transaction", args, alice))).toMatch(
      /"error"|"isError":true/,
    );
  }
  expect(await txCount()).toBe(3);

  expect((await app("ai/access", { consentId: "consent-alice", access: "revoked" })).status).toBe(
    200,
  );
  expect(JSON.stringify(await tool("delete_transaction", { id: "tx-1" }, alice))).toMatch(
    /"error"|"isError":true/,
  );
  expect(await txCount()).toBe(3);
  expect(await marked("tx-1")).toEqual(unmarked);
});

test("a grant that changed after the tool read it cannot delete, and the live generation can", async () => {
  await enable();
  const grant = z
    .object({ consentId: z.string(), clientId: z.string(), generation: z.number() })
    .parse(
      await db
        .prepare("SELECT consentId, clientId, generation FROM mcpGrants WHERE userId = 'alice'")
        .first(),
    );
  const ledger = new Ledger(db, "alice");
  const before = await dayRows();
  expect((await app("ai/access", { consentId: "consent-alice", access: "write" })).status).toBe(
    200,
  );

  await expect(ledger.deleteTransaction("tx-1", grant)).rejects.toMatchObject({ status: 403 });
  expect(await txCount()).toBe(3);
  expect(await marked("tx-1")).toEqual(unmarked);
  expect(await dayRows()).toEqual(before);

  await expect(
    ledger.deleteTransaction("tx-1", { ...grant, generation: grant.generation + 1 }),
  ).resolves.toMatchObject({ id: "tx-1" });
  expect(await txCount()).toBe(2);
  expect(await marked("tx-1")).toMatchObject({
    deletedBy: "mcp",
    deletedConsentId: grant.consentId,
  });
});

test("the web route deletes only the signed-in Owner's Transaction, and Home, the month, history and the Payee drop it", async () => {
  const path = "home?today=2026-09-03";
  const before = (await (await app(path)).json()) as { revision: string };
  const check = "&revision=" + encodeURIComponent(before.revision);

  expect((await app("transaction/delete", { id: "bob-tx" })).status).toBe(404);
  for (const body of [{}, { id: "" }, { id: "tx-1", userId: "bob" }, { id: 7 }]) {
    expect((await app("transaction/delete", body)).status, JSON.stringify(body)).toBe(400);
  }
  expect(await txCount("bob")).toBe(1);
  expect(await txCount()).toBe(3);
  expect(await marked("bob-tx")).toEqual(unmarked);

  expect(await (await app("transaction/delete", { id: "tx-1" })).json()).toEqual({
    deleted: true,
    id: "tx-1",
  });
  expect(await marked("tx-1")).toMatchObject({ deletedBy: "owner", deletedConsentId: null });
  expect(await (await app("transaction/delete", { id: "tx-1" })).json()).toEqual({
    deleted: true,
    id: "tx-1",
  });

  const home = (await (await app(path + check)).json()) as {
    data: { spentMinor: number; transactions: { _id: string }[] };
  };
  expect(home.data.spentMinor).toBe(-1000);
  expect(home.data.transactions.map(({ _id }) => _id)).not.toContain("tx-1");
  const month = (await (await app("dashboard?month=2026-09&today=2026-09-03")).json()) as {
    data: { transactions: { _id: string }[] };
  };
  expect(month.data.transactions.map(({ _id }) => _id)).not.toContain("tx-1");
  const history = (await (await app("history?today=2026-09-03")).json()) as { _id: string }[];
  expect(history.map(({ _id }) => _id)).not.toContain("tx-1");
  const payee = (await (await app("payee?name=STUDIO%20%CE%A9&today=2026-09-03")).json()) as {
    count: number;
    transactions: { _id: string }[];
  };
  expect(payee.transactions.map(({ _id }) => _id)).toEqual(["tx-2"]);
  expect(payee.count).toBe(1);
});

test("Home's own check reads a deleted Transaction as gone, so it repairs nothing", async () => {
  const bearer = await enable();
  const now = Date.now();
  await tool("delete_transaction", { id: "tx-1" }, bearer);
  await db
    .prepare("UPDATE ownerHomeState SET checkedAt = ? WHERE userId <> 'alice'")
    .bind(now)
    .run();
  await db
    .prepare(
      "UPDATE ownerHomeState SET checkedAt = 0, checkedDay = '2026-09-02' WHERE userId = 'alice'",
    )
    .run();
  const counts = () =>
    db
      .prepare(
        "SELECT COALESCE(SUM(checks), 0) AS checks, COALESCE(SUM(repairs), 0) AS repairs FROM homeChecks",
      )
      .first<{ checks: number; repairs: number }>();
  const before = await counts();

  await checkHome(db, now);

  expect(
    await db
      .prepare("SELECT checkedAt FROM ownerHomeState WHERE userId = 'alice'")
      .first("checkedAt"),
  ).toBe(now);
  expect((await counts())!.repairs).toBe(before!.repairs);
  expect((await dayRows()).map(({ date }) => date)).toEqual(["2026-09-02", "2026-09-03"]);
});

test("every tool has a display title, and the text the assistant reads stays out of engineer talk", async () => {
  const bearer = await enable();
  const tools = z
    .object({
      result: z.object({
        tools: z.array(z.object({ name: z.string(), title: z.string(), description: z.string() })),
      }),
    })
    .parse(await rpc("tools/list", {}, bearer)).result.tools;
  expect(tools.length).toBeGreaterThan(20);
  for (const { name, title, description } of tools) {
    expect(title, name).not.toMatch(/_/);
    // The model repeats these words back to the person.
    expect(description, name).not.toMatch(
      /\b(ledger|deterministic(ally)?|idempotent|query-bound|409)\b/i,
    );
  }
  const instructions = z.object({ result: z.object({ instructions: z.string() }) }).parse(
    await rpc(
      "initialize",
      {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "fixture", version: "1" },
      },
      bearer,
    ),
  ).result.instructions;
  expect(instructions).toMatch(/Reply in the language they wrote in/);
  expect(instructions).toMatch(/Save at once, without asking/);
  expect(instructions).toMatch(/Never transcribe, play or describe it first/);
  const upload = tools.find(({ name }) => name === "create_media_upload");
  expect(upload?.description).toMatch(/upload it untouched, with no transcript/);
});

test("a typed payment saves in two calls and answers with the line to send", async () => {
  const bearer = await enable("dad");
  const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
  const draft = z
    .object({
      draft: z.object({ id: z.string() }),
      summaryText: z.string(),
      duplicates: z.array(z.unknown()),
    })
    .parse(
      data(
        await tool(
          "draft_transaction",
          {
            amountMinor: 19_700_000,
            counterparty: "Guardian",
            occurredDate: today,
            occurredTime: "19:30",
          },
          bearer,
        ),
      ),
    );
  expect(draft.duplicates).toEqual([]);
  expect(draft.summaryText).toMatch(/^Guardian · Rp 197\.000 · .+ · \d+ \w+ \d{4}, 19\.30$/);
  const saved = z
    .object({ summaryText: z.string() })
    .parse(data(await tool("commit_draft", { id: draft.draft.id, groupId: "personal" }, bearer)));
  expect(saved.summaryText).toMatch(/^Tercatat: Guardian · Rp 197\.000 · Perawatan diri · /);
});
