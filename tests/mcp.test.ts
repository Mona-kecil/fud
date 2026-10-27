// @vitest-environment node
import { readFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import { build } from "esbuild";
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
    bindings: {
      WORKOS_CLIENT_ID: "client_fud",
      WORKOS_ISSUER: appIssuer,
      WORKOS_AUTHKIT_ORIGIN: issuer,
      MCP_RESOURCE_URL: `${origin}/mcp`,
      APP_ORIGIN: "https://fud.fixture",
    },
    outboundService: async (request: Request) => {
      calls.push(request.url);
      return Response.json({ keys: [jwk] });
    },
  });
  db = await runtime.getD1Database("DB");
  for (const file of [
    "0001.sql",
    "0002_preferences.sql",
    "0003_push_ownership.sql",
    "0004_ai_access.sql",
  ])
    await db.batch(
      (await readFile(new URL(`../migrations/${file}`, import.meta.url), "utf8"))
        .split(";")
        .filter((sql) => sql.trim())
        .map((sql) => db.prepare(sql)),
    );
}, 30_000);
afterAll(async () => runtime?.dispose());
beforeEach(async () => {
  for (const table of [
    "groupChangeBatches",
    "mcpGrants",
    "ownerGroupVersions",
    "transactions",
    "inboundEmails",
    "payees",
    "ownerPreferences",
  ])
    await db.prepare(`DELETE FROM ${table}`).run();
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
  } = {},
) {
  return new SignJWT({
    client_id: options.client ?? (options.app ? "client_fud" : "client_ai"),
    ...(options.sid === false ? {} : { sid: options.app ? "session" : `consent-${user}` }),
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
    everydayMinor: 9000,
    bigMinor: 0,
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
