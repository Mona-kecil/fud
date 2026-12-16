// @vitest-environment node
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { applyMigrations } from "../scripts/local-schema.mjs";
import type { Env } from "../worker/env";
import { HttpError } from "../worker/errors";
import { downloadReport, listReports, signReportLink, storeReport } from "../worker/reports";
import { rangeWindow } from "../domain/export";
import { fixtureReport } from "./fixtures/report";

const origin = "https://api.fud.fixture";
const secret = "fixture-report-secret-0123456789abcdef";
const DAY = 86_400_000;
const grant = { consentId: "consent-alice", generation: 0 };
const owner = { userId: "alice", grant };

let runtime: Miniflare;
let env: Env;
let bucket: Awaited<ReturnType<Miniflare["getR2Bucket"]>>;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;

beforeAll(async () => {
  runtime = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('unused'); } }",
    compatibilityDate: "2026-07-30",
    d1Databases: ["DB"],
    r2Buckets: ["REPORTS"],
  });
  db = await runtime.getD1Database("DB");
  bucket = await runtime.getR2Bucket("REPORTS");
  await applyMigrations(db);
  env = { DB: db, REPORTS: bucket, REPORT_LINK_SECRET: secret } as unknown as Env;
}, 60_000);
afterAll(async () => runtime?.dispose());
beforeEach(async () => {
  await db.prepare("DELETE FROM mcpGrants").run();
  await db
    .prepare(
      "INSERT INTO mcpGrants (userId, consentId, clientId, access, createdAt) VALUES ('alice', 'consent-alice', 'client_ai', 'read', 0)",
    )
    .run();
  for (const { key } of (await bucket.list()).objects) await bucket.delete(key);
});

const get = (path: string, now?: number, init?: RequestInit) =>
  downloadReport(new Request(`${origin}${path}`, init), env, now);
const tokenOf = (url: string) => new URL(url).pathname.replace("/reports/", "");
const store = (format: "pdf" | "xlsx" | "csv" = "csv") =>
  storeReport(env, origin, owner, fixtureReport(5), format);

test("a valid link downloads the stored file with private headers", async () => {
  const file = await store("pdf");
  const response = await get(new URL(file.url).pathname);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-disposition")).toBe(
    `attachment; filename="${file.filename}"`,
  );
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(new TextDecoder().decode((await response.arrayBuffer()).slice(0, 4))).toBe("%PDF");
});

test("every failure answers the same bare 404", async () => {
  const file = await store();
  const token = tokenOf(file.url);
  const key = (await bucket.list()).objects[0].key;
  const now = Date.now();
  const sign = (claims: Partial<Parameters<typeof signReportLink>[1]>) =>
    signReportLink(secret, {
      key,
      userId: "alice",
      consentId: "consent-alice",
      generation: 0,
      exp: now + DAY,
      ...claims,
    });
  const [body, signature] = token.split(".");
  const flipped = `${signature.slice(0, -2)}${signature.endsWith("AA") ? "BB" : "AA"}`;

  const failures: [string, Promise<Response>][] = [
    ["expired", get(`/reports/${token}`, now + 8 * DAY)],
    ["tampered signature", get(`/reports/${body}.${flipped}`)],
    [
      "payload from another signature",
      get(`/reports/${(await sign({ userId: "bob" })).split(".")[0]}.${signature}`),
    ],
    [
      "other secret",
      get(
        `/reports/${await signReportLink("another-secret-0123456789abcdefghij", { key, userId: "alice", consentId: "consent-alice", generation: 0, exp: now + DAY })}`,
      ),
    ],
    [
      "key outside the user's prefix",
      (async () => get(`/reports/${await sign({ userId: "bob" })}`))(),
    ],
    ["wrong grant generation", (async () => get(`/reports/${await sign({ generation: 1 })}`))()],
    [
      "unknown consent",
      (async () => get(`/reports/${await sign({ consentId: "consent-other" })}`))(),
    ],
    ["missing object", (async () => get(`/reports/${await sign({ key: "alice/none/x.csv" })}`))()],
    ["garbage", get("/reports/not-a-token")],
    ["no token", get("/reports/")],
    ["wrong method", get(`/reports/${token}`, undefined, { method: "POST" })],
  ];
  for (const [name, pending] of failures) {
    const response = await pending;
    expect([name, response.status]).toEqual([name, 404]);
    expect(await response.json()).toEqual({ error: "Report not found." });
  }
  expect((await get(`/reports/${token}`)).status).toBe(200);
});

test("the list holds a file stored before custom ranges next to a custom one", async () => {
  await bucket.put("alice/old-report/fud-laporan-mingguan-2026-08-31.csv", "x", {
    customMetadata: {
      createdAt: "2026-09-07T00:00:00.000Z",
      period: "weekly",
      from: "2026-08-31",
      through: "2026-09-06",
      format: "csv",
    },
  });
  const custom = fixtureReport(5, rangeWindow("2026-09-01", "2026-09-14", "2026-10-01"));
  await storeReport(env, origin, owner, custom, "csv");

  const listed = await listReports(env, origin, owner, 10);
  expect(listed.map(({ period, from, through }) => ({ period, from, through }))).toEqual(
    expect.arrayContaining([
      { period: "weekly", from: "2026-08-31", through: "2026-09-06" },
      { period: "custom", from: "2026-09-01", through: "2026-09-14" },
    ]),
  );
  expect(listed).toHaveLength(2);
  expect(listed.find(({ period }) => period === "custom")?.file.filename).toBe(
    "fud-laporan-14-hari-2026-09-01-sampai-2026-09-14.csv",
  );
});

test("a revoked or regenerated grant ends the link", async () => {
  const token = tokenOf((await store()).url);
  expect((await get(`/reports/${token}`)).status).toBe(200);
  await db.prepare("UPDATE mcpGrants SET access = 'write', generation = generation + 1").run();
  expect((await get(`/reports/${token}`)).status).toBe(404);
  const renewed = tokenOf(
    (await listReports(env, origin, { userId: "alice", grant: { ...grant, generation: 1 } }, 5))[0]
      .file.url,
  );
  expect((await get(`/reports/${renewed}`)).status).toBe(200);
  await db.prepare("UPDATE mcpGrants SET access = 'revoked', generation = generation + 1").run();
  expect((await get(`/reports/${renewed}`)).status).toBe(404);
});

test("an object older than 90 days is neither served nor listed", async () => {
  const token = tokenOf((await store()).url);
  const uploaded = (await bucket.list()).objects[0].uploaded.getTime();
  const longLived = await signReportLink(secret, {
    key: (await bucket.list()).objects[0].key,
    userId: "alice",
    consentId: "consent-alice",
    generation: 0,
    exp: uploaded + 200 * DAY,
  });
  expect((await get(`/reports/${longLived}`, uploaded + 89 * DAY)).status).toBe(200);
  expect((await get(`/reports/${longLived}`, uploaded + 91 * DAY)).status).toBe(404);
  expect(token).toBeTruthy();
  expect(await listReports(env, origin, owner, 10, uploaded + 89 * DAY)).toHaveLength(1);
  expect(await listReports(env, origin, owner, 10, uploaded + 91 * DAY)).toHaveLength(0);
});

test("missing storage or secret fails file formats with 503 and downloads with 404", async () => {
  const report = fixtureReport(2);
  for (const bare of [
    { DB: db, REPORT_LINK_SECRET: secret },
    { DB: db, REPORTS: bucket },
    { DB: db, REPORTS: bucket, REPORT_LINK_SECRET: "short" },
  ]) {
    const missing = bare as unknown as Env;
    await expect(storeReport(missing, origin, owner, report, "pdf")).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining("json"),
    });
    await expect(listReports(missing, origin, owner, 5)).rejects.toBeInstanceOf(HttpError);
    expect((await downloadReport(new Request(`${origin}/reports/a.b`), missing)).status).toBe(404);
  }
});
