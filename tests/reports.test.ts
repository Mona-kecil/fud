// @vitest-environment node
import { applyMigrations } from "../scripts/local-schema.mjs";
import { createHmac } from "node:crypto";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { formatWhatsAppReport } from "../domain/export";
import { payeeKey } from "../domain/payee";
import type { Job } from "../worker/env";
import { Ledger } from "../worker/ledger";

let runtime: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
const secret = "fixture-webhook-secret";
const webhookUrl = "https://nouride.fixture/hooks/fud";
const sent: { url: string; headers: Headers; body: string }[] = [];
const jobs: Job[] = [];
let webhookStatus = 200;

// Monday 2026-09-14, 08:05 in Jakarta. The weekly report covers 2026-09-07 to 2026-09-13.
const monday = Date.parse("2026-09-14T08:05:00+07:00");
const weeklyJob = {
  kind: "report",
  userId: "alice",
  period: "weekly",
  through: "2026-09-13",
} as const;

beforeAll(async () => {
  const bundle = await build({
    stdin: {
      contents: `import app from './worker/index';
        const strip = (env, url) => url.searchParams.has('noenv')
          ? { ...env, NOURIDE_WEBHOOK_URL: undefined, NOURIDE_WEBHOOK_SECRET: undefined }
          : env;
        export default {
          async fetch(request, env) {
            const url = new URL(request.url);
            if (url.pathname === '/__job') {
              const result = { acked: 0, retried: 0 };
              await app.queue({messages:[{body:await request.json(),ack(){result.acked++},retry(){result.retried++}}]},strip(env, url));
              return Response.json(result);
            }
            if (url.pathname === '/__cron') {
              await app.scheduled({ scheduledTime: Number(url.searchParams.get('now')) },strip(env, url));
              return Response.json({ok:true});
            }
            return new Response(null,{status:404});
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
    queueProducers: { JOBS: "reports" },
    queueConsumers: { reports: { maxBatchSize: 1, maxBatchTimeout: 0 } },
    bindings: {
      WORKOS_CLIENT_ID: "client_fixture",
      WORKOS_ISSUER: "https://api.workos.com",
      APP_ORIGIN: "https://fud.fixture",
      NOURIDE_WEBHOOK_URL: webhookUrl,
      NOURIDE_WEBHOOK_SECRET: secret,
    },
    outboundService: async (request: Request) => {
      const body = await request.text();
      if (request.url === "https://jobs.fixture/") {
        jobs.push(JSON.parse(body));
        return Response.json({});
      }
      sent.push({ url: request.url, headers: new Headers(request.headers), body });
      return new Response(null, { status: webhookStatus });
    },
  });
  db = await runtime.getD1Database("DB");
  await applyMigrations(db);
}, 30_000);
afterAll(async () => runtime?.dispose());

beforeEach(async () => {
  await db.batch(
    ["reportSchedules", "mcpGrants", "transactions", "inboundEmails", "payees"].map((table) =>
      db.prepare(`DELETE FROM ${table}`),
    ),
  );
  sent.length = 0;
  jobs.length = 0;
  webhookStatus = 200;
  await grant("alice", "write");
  await schedule("alice", "weekly", "2026-09-06");
  await db.batch([
    db.prepare(
      `INSERT INTO inboundEmails (userId,_id,_creationTime,gmailMessageId,mailbox,"from",subject,receivedAt,parse) VALUES ('alice','email-1',0,'gmail-1','mailbox','sender','subject',0,'{"status":"unrecognized"}')`,
    ),
    db
      .prepare(
        "INSERT INTO transactions (userId,_id,_creationTime,emailId,amountMinor,currency,direction,counterparty,payeeKey,occurredAt,parserId,reference) VALUES ('alice','tx-1',0,'email-1',4500000,'IDR','debit','Studio Fixture',?,?,'fixture','ref-1')",
      )
      .bind(payeeKey("Studio Fixture"), Date.parse("2026-09-10T12:00:00+07:00")),
  ]);
});

async function grant(userId: string, access: "read" | "write" | "revoked", generation = 0) {
  await db
    .prepare(
      "INSERT OR REPLACE INTO mcpGrants (userId, consentId, clientId, access, generation, createdAt) VALUES (?, ?, 'client_nouride', ?, ?, 0)",
    )
    .bind(userId, `consent-${userId}`, access, generation)
    .run();
}
async function schedule(userId: string, period: string, lastSentThrough: string | null) {
  await db
    .prepare(
      "INSERT OR REPLACE INTO reportSchedules (userId, period, consentId, clientId, grantGeneration, lastSentThrough, createdAt, updatedAt) VALUES (?, ?, ?, 'client_nouride', 0, ?, 0, 0)",
    )
    .bind(userId, period, `consent-${userId}`, lastSentThrough)
    .run();
}
const cron = (now: number, suffix = "") =>
  runtime.dispatchFetch(`https://worker.fixture/__cron?now=${now}${suffix}`);
async function run(job: object, suffix = "") {
  const response = await runtime.dispatchFetch(`https://worker.fixture/__job?${suffix}`, {
    method: "POST",
    body: JSON.stringify(job),
  });
  return response.json();
}
const lastSent = async (period = "weekly") =>
  (
    await db
      .prepare("SELECT lastSentThrough FROM reportSchedules WHERE userId='alice' AND period=?")
      .bind(period)
      .first<{ lastSentThrough: string | null }>()
  )?.lastSentThrough;
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

test("cron enqueues a due report once and not again on the next run", async () => {
  await cron(Date.parse("2026-09-14T07:55:00+07:00"));
  await settle();
  expect(jobs).toEqual([]);

  await cron(monday);
  await expect.poll(() => jobs).toEqual([weeklyJob]);
  await cron(monday + 5 * 60_000);
  await cron(monday + 10 * 60_000);
  await settle();
  expect(jobs).toEqual([weeklyJob]);
});

test("a claim whose job vanished is enqueued again after the lease", async () => {
  await cron(monday);
  await expect.poll(() => jobs.length).toBe(1);
  await cron(monday + 61 * 60_000);
  await expect.poll(() => jobs.length).toBe(2);
});

test("cron enqueues nothing after delivery or without webhook settings", async () => {
  await cron(monday, "&noenv=1");
  await settle();
  expect(jobs).toEqual([]);

  await cron(monday);
  await expect.poll(() => jobs.length).toBe(1);
  expect(await run(weeklyJob)).toEqual({ acked: 1, retried: 0 });
  await cron(monday + 5 * 60_000);
  await settle();
  expect(jobs.length).toBe(1);
});

test("delivery signs the exact body, carries the idempotency key and records the period", async () => {
  expect(await run(weeklyJob)).toEqual({ acked: 1, retried: 0 });
  expect(sent).toHaveLength(1);
  const [{ url, headers, body }] = sent;
  expect(url).toBe(webhookUrl);
  expect(headers.get("Idempotency-Key")).toBe("report:alice:weekly:2026-09-13");
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(headers.get("X-Fud-Signature") ?? "");
  expect(match).not.toBeNull();
  const [, timestamp, signature] = match!;
  expect(Math.abs(Date.now() / 1000 - Number(timestamp))).toBeLessThan(60);
  expect(signature).toBe(createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex"));
  const payload = JSON.parse(body);
  expect(payload).toMatchObject({
    ownerId: "alice",
    period: "weekly",
    from: "2026-09-07",
    through: "2026-09-13",
    report: { period: "weekly", from: "2026-09-07", through: "2026-09-13" },
  });
  expect(payload.report.transactions).toHaveLength(1);
  expect(payload.whatsapp).toBe(formatWhatsAppReport(payload.report));
  expect(await lastSent()).toBe("2026-09-13");
  expect(
    await new Ledger(db, "alice").exportReport({ period: "weekly", anchorDate: "2026-09-13" }),
  ).toEqual(payload.report);

  // A redelivered job for a sent period sends nothing.
  expect(await run(weeklyJob)).toEqual({ acked: 1, retried: 0 });
  expect(sent).toHaveLength(1);
});

test("a failed delivery retries and leaves the period unsent", async () => {
  webhookStatus = 500;
  expect(await run(weeklyJob)).toEqual({ acked: 0, retried: 1 });
  expect(sent).toHaveLength(1);
  expect(await lastSent()).toBe("2026-09-06");

  webhookStatus = 200;
  expect(await run(weeklyJob)).toEqual({ acked: 1, retried: 0 });
  expect(await lastSent()).toBe("2026-09-13");
});

test.each([
  ["revoked", () => grant("alice", "revoked", 1)],
  ["regenerated", () => grant("alice", "write", 1)],
  ["re-registered", () => db.prepare("UPDATE mcpGrants SET clientId = 'client_other'").run()],
  ["removed", () => db.prepare("DELETE FROM mcpGrants").run()],
])("a %s grant deletes the schedule and sends nothing", async (_name, change) => {
  await change();
  expect(await run(weeklyJob)).toEqual({ acked: 1, retried: 0 });
  expect(sent).toEqual([]);
  expect(await db.prepare("SELECT 1 FROM reportSchedules").first()).toBeNull();
});

test("a read grant still receives reports", async () => {
  await grant("alice", "read");
  expect(await run(weeklyJob)).toEqual({ acked: 1, retried: 0 });
  expect(sent).toHaveLength(1);
});

test("missing webhook settings skip delivery and keep the schedule", async () => {
  expect(await run(weeklyJob, "noenv=1")).toEqual({ acked: 1, retried: 0 });
  expect(sent).toEqual([]);
  expect(await lastSent()).toBe("2026-09-06");
});

test("a job for a disabled schedule sends nothing", async () => {
  await db.prepare("DELETE FROM reportSchedules").run();
  expect(await run(weeklyJob)).toEqual({ acked: 1, retried: 0 });
  expect(sent).toEqual([]);
});
