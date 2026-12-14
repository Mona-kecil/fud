// @vitest-environment node
import { applyMigrations } from "../scripts/local-schema.mjs";
import { Miniflare } from "miniflare";
import { beforeAll, afterAll, beforeEach, expect, test, vi } from "vitest";
import { reserveCall } from "../worker/ai-usage";
import type { Env } from "../worker/env";
import { meter, measurement, recordBackground } from "../worker/metrics";
import { operations, pruneOperations } from "../worker/operations";
import { jakartaDate } from "../domain/spendingRules";

let runtime: Miniflare;
let env: Env;
beforeAll(async () => {
  runtime = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response()}}",
    d1Databases: ["DB"],
  });
  const DB = await runtime.getD1Database("DB");
  env = { DB, FUD_OPERATOR_IDS: "root, oncall", FUD_SAMPLE_EVERY: "1" } as Env;
  await applyMigrations(DB);
});
beforeEach(async () => {
  for (const table of ["apiMetrics", "aiUsage", "gmailConnections", "backgroundMetrics"])
    await env.DB.prepare("DELETE FROM " + table).run();
});
afterAll(async () => runtime.dispose());

test("only exact operator subjects see aggregate counters, including missing provider usage", async () => {
  for (const [ids, owner] of [
    [undefined, "root"],
    ["root", "roo"],
    ["root, oncall", "other"],
  ] as const)
    await expect(operations({ ...env, FUD_OPERATOR_IDS: ids }, owner)).rejects.toMatchObject({
      status: 404,
    });
  await env.DB.prepare(
    `INSERT INTO gmailConnections (userId,id,emailAddress,sources,days,consentFrom,tokens,syncedThrough,lastError)
    VALUES ('private-owner','secret-id','secret@example.com','[]',30,0,'secret-token',0,'temporary')`,
  ).run();
  const finish = await reserveCall(env, "private-owner", "ask");
  await finish(
    true,
    {
      prompt_tokens: 60,
      completion_tokens: 20,
      prompt_tokens_details: { cached_tokens: 40 },
    },
    "2.4444e-5",
  );
  await (
    await reserveCall(env, "private-owner", "ask")
  )(false, null);
  await reserveCall(env, "private-owner", "ask");
  const result = await operations(env, "oncall");
  expect(result.gmail).toMatchObject({ errors: 1, late: 1, connections: 1 });
  expect(result.usage).toEqual([
    {
      feature: "ask",
      calls: 3,
      priced: 1,
      nanoUsd: 24444,
      failed: 1,
      today: 3,
      unsettled: 1,
      measured: 1,
      prompt: 60,
      completion: 20,
      cached: 40,
      cacheMeasured: 1,
    },
  ]);
  expect(JSON.stringify(result)).not.toMatch(/private-owner|secret|example.com/);
});

test("one atomic call cap covers concurrent features, resets in Jakarta and fails closed", async () => {
  const config = { ...env, FUD_AI_DAILY_CALLS: "2", FUD_AI_MONTHLY_CALLS: "3" };
  const now = vi.spyOn(Date, "now");
  try {
    now.mockReturnValue(Date.parse("2026-10-30T16:59:59Z"));
    const requests = await Promise.allSettled(
      (["ask", "category", "receipt", "ask"] as const).map((feature) =>
        reserveCall(config, "a", feature),
      ),
    );
    expect(requests.filter((result) => result.status === "fulfilled")).toHaveLength(2);
    await reserveCall(config, "b", "receipt");
    now.mockReturnValue(Date.parse("2026-10-30T17:00:00Z"));
    await reserveCall(config, "a", "ask");
    await expect(reserveCall(config, "a", "category")).rejects.toThrow(/limit/);
    now.mockReturnValue(Date.parse("2026-10-31T17:00:00Z"));
    await reserveCall(config, "a", "ask");
    await expect(
      reserveCall({ ...config, FUD_AI_DAILY_CALLS: "oops" }, "b", "ask"),
    ).rejects.toThrow(/limit/);
  } finally {
    now.mockRestore();
  }
});

test("sampled read metadata, gzip and conditional checks stay anonymous and expire", async () => {
  const url = "https://fud.test/home?today=" + jakartaDate(Date.now());
  expect(measurement(new Request(url), { ...env, FUD_OPERATOR_IDS: undefined })).toBeUndefined();
  for (let i = 0; i < 2; i++) {
    const metric = measurement(new Request(url), env)!;
    const db = metric.env.DB;
    await db.prepare("SELECT 1 AS n").first();
    await db.batch([db.prepare("SELECT ?").bind(1), db.prepare("SELECT 2")]);
    await metric.record(200, JSON.stringify({ private: "secret".repeat(1000) }));
  }
  await measurement(new Request(url), env)!.record(200, '{"unchanged":true}');
  await measurement(new Request(url), env)!.record(503, "secret");
  const result = await operations(env, "root");
  expect(result.routes[0]).toMatchObject({ samples: 2, errors: 1, queries: 6 });
  expect(result.routes[0].bytes95).toBeLessThanOrEqual(200);
  expect(result.routes[1]).toMatchObject({ samples: 1, bytes95: 32 });
  expect(JSON.stringify(await env.DB.prepare("SELECT * FROM apiMetrics").all())).not.toContain(
    "secret",
  );
  await env.DB.prepare("UPDATE apiMetrics SET hour=0").run();
  await pruneOperations(env);
  expect((await operations(env, "root")).routes[0].samples).toBe(0);
});

test("a receipt backfill cannot exhaust the allowance for interactive calls", async () => {
  const envWithCaps = { ...env, FUD_AI_RECEIPT_DAILY: "1", FUD_AI_RECEIPT_MONTHLY: "2" };
  await reserveCall(envWithCaps, "a", "receipt");
  await expect(reserveCall(envWithCaps, "a", "receipt")).rejects.toMatchObject({ status: 429 });
  await reserveCall(envWithCaps, "a", "ask");
  await reserveCall(envWithCaps, "a", "category");
  expect(await env.DB.prepare("SELECT SUM(calls) AS total FROM aiUsage").first("total")).toBe(3);
});

test("the benchmark and sampled API count batched D1 reads without sharing request state", async () => {
  const first = meter(env.DB);
  const second = meter(env.DB);
  await reserveCall(env, "test", "ask");
  const reads = await first.database.batch([
    first.database.prepare("SELECT calls FROM aiUsage WHERE userId=?").bind("test"),
  ]);
  expect(first.stats).toMatchObject({
    rowsRead: reads[0].meta.rows_read,
    rowsWritten: 0,
    queries: 1,
  });
  expect(second.stats).toEqual({ rowsRead: 0, rowsWritten: 0, queries: 0 });
});

test("hourly drilldowns separate sampled successes from all failures and provider limits", async () => {
  const req = new Request("https://fud.test/ai/chat?private=ignore", { method: "POST" });
  await measurement(req, env)!.record(200, 3700);
  const random = vi.spyOn(Math, "random").mockReturnValue(0.99);
  try {
    const sampled = { ...env, FUD_SAMPLE_EVERY: "10" };
    await measurement(req, sampled)!.record(200, 1200);
    await measurement(req, sampled)!.record(502, "provider message");
    await measurement(req, sampled)!.record(429, "owner budget");
  } finally {
    random.mockRestore();
  }
  await recordBackground(env, "gmail", true, Date.now() - 48 * 3600000);
  await recordBackground(env, "merchant", false, Date.now());
  const today = await operations(env, "root");
  expect(today.routes.find((r) => r.endpoint === "chat")).toMatchObject({
    samples: 1,
    errors: 1,
    limited: 1,
    hours: [{ samples: 1, errors: 1, limited: 1 }],
  });
  expect(today.background).toContainEqual({
    job: "gmail",
    completed: 0,
    failed: 0,
    lastFailure: null,
  });
  const week = await operations(env, "root", 168);
  expect(week.background).toContainEqual({
    job: "gmail",
    completed: 0,
    failed: 1,
    lastFailure: expect.any(Number),
  });
  expect(JSON.stringify(week)).not.toMatch(/ignore|provider message|owner budget/);
});
