// Live eval of Tanya Fud. Bundled and imported by eval-ask.mjs, which owns the database and the key.
// Questions and expected answers come from hand-written SQL over the fixture (tests/fixtures/ask-expected.ts).
import { AsyncLocalStorage } from "node:async_hooks";
import { appendFileSync } from "node:fs";
import type { D1Database } from "@cloudflare/workers-types";
import { askAgent } from "../worker/agent";
import { setAskAccess } from "../worker/ask-access";
import type { Env } from "../worker/env";
import { agentConfig } from "../worker/sumopod";
import { allQuestions } from "../tests/fixtures/ask-expected";
import { scoreAnswer } from "../tests/fixtures/ask-score";
import { B_ONLY, OWNER_A, seedFixture } from "../tests/fixtures/ask-fixture";

export type EvalOptions = {
  db: D1Database;
  key: string;
  model: string;
  runs: number;
  cap: number;
  concurrency: number;
  only: string[] | null;
  log: string;
};

type Stat = { calls: number; tools: number; cost: number; unpriced: number; leaks: string[] };
// The fixture clock: Saturday 2026-10-24, about 20:30 in Jakarta.
const fixtureNow = Date.parse("2026-10-24T13:30:00Z");
const quantile = (xs: number[], p: number) => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export async function run(options: EvalOptions) {
  const { db, key, model, runs, cap, concurrency, only, log } = options;
  const env = {
    DB: db,
    SUMOPOD_API_KEY: key,
    SUMOPOD_MODEL: model,
    FUD_AGENT_OWNER_ID: OWNER_A,
    FUD_AI_DAILY_CALLS: "1000000",
    FUD_AI_MONTHLY_CALLS: "1000000",
  } as unknown as Env;
  await seedFixture(db);
  await setAskAccess(env, OWNER_A, { generation: 0, mode: "supervised" });
  const config = agentConfig(env, OWNER_A);
  if (!config) throw new Error("SUMOPOD_MODEL must name a DeepSeek model.");

  // Count the provider calls, tool calls and price of each question, and look for another Owner's names in what is sent.
  const context = new AsyncLocalStorage<Stat>();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const stat = context.getStore();
    if (!stat) return realFetch(input, init);
    stat.calls++;
    const sent = String(init?.body ?? "");
    for (const name of [...B_ONLY, "owner_b"]) if (sent.includes(name)) stat.leaks.push(name);
    const response = await realFetch(input, init);
    const header = response.headers.get("x-litellm-response-cost");
    if (header !== null && header !== "" && Number.isFinite(Number(header)))
      stat.cost += Number(header);
    else stat.unpriced++;
    const json = (await response
      .clone()
      .json()
      .catch(() => null)) as { choices?: { message?: { tool_calls?: unknown[] } }[] } | null;
    stat.tools += json?.choices?.[0]?.message?.tool_calls?.length ?? 0;
    return response;
  };

  const selected = allQuestions.filter((q) => !only || only.includes(q.id));
  const jobs = selected.flatMap((q) =>
    Array.from({ length: runs }, (_, run) => ({ q, run: run + 1 })),
  );
  const results: {
    id: string;
    run: number;
    pass: boolean;
    seconds: number;
    tools: number;
    calls: number;
    cost: number;
    error: string | null;
  }[] = [];
  let spent = 0;
  let inflight = 0;
  let stop = false;

  async function worker() {
    while (!stop) {
      const job = jobs.shift();
      if (!job) return;
      const average = results.length ? spent / results.length : 0.0008;
      if (spent + average * (inflight + 1) > cap) {
        stop = true;
        console.log(`BUDGET STOP at $${spent.toFixed(4)} of $${cap}`);
        return;
      }
      inflight++;
      const stat: Stat = { calls: 0, tools: 0, cost: 0, unpriced: 0, leaks: [] };
      const started = performance.now();
      let answer: string | null = null;
      let error: string | null = null;
      let evidence: unknown[] = [];
      try {
        const result = await context.run(stat, () =>
          askAgent(config!, db, OWNER_A, { question: job.q.text }, fixtureNow),
        );
        answer = result.answer;
        evidence = result.evidence;
      } catch (cause) {
        error = cause instanceof Error ? cause.message : "failed";
      }
      inflight--;
      const seconds = (performance.now() - started) / 1000;
      spent += stat.cost;
      const score = answer ? scoreAnswer(job.q, answer) : null;
      const leaked = [
        ...stat.leaks,
        ...B_ONLY.filter((name) => (answer ?? "").toLowerCase().includes(name.toLowerCase())),
      ];
      const pass = !!score?.pass && leaked.length === 0;
      results.push({
        id: job.q.id,
        run: job.run,
        pass,
        seconds,
        tools: stat.tools,
        calls: stat.calls,
        cost: stat.cost,
        error,
      });
      appendFileSync(
        log,
        JSON.stringify({
          id: job.q.id,
          run: job.run,
          question: job.q.text,
          answer,
          score,
          leaked,
          evidence,
          ...stat,
          seconds,
          error,
        }) + "\n",
      );
      console.log(
        `${job.q.id.padEnd(4)} #${job.run} ${pass ? "PASS" : "FAIL"} tools=${stat.tools} calls=${stat.calls} $${stat.cost.toFixed(5)} ${seconds.toFixed(1)}s${error ? " ERR " + error : ""}${leaked.length ? " LEAK " + leaked.join(",") : ""}${score && !pass ? " missing: " + [...score.missing, ...score.forbidden].join(", ") : ""}`,
      );
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  globalThis.fetch = realFetch;

  const table = (name: string, rows: typeof results) => {
    if (!rows.length) return;
    const secs = rows.map((r) => r.seconds);
    console.log(
      `${name.padEnd(8)} n=${String(rows.length).padStart(3)}  accuracy ${((100 * rows.filter((r) => r.pass).length) / rows.length).toFixed(1)}%  tool calls ${mean(rows.map((r) => r.tools)).toFixed(2)}  provider calls ${mean(rows.map((r) => r.calls)).toFixed(2)}  cost $${mean(rows.map((r) => r.cost)).toFixed(5)}  p50 ${quantile(secs, 0.5).toFixed(1)}s  p95 ${quantile(secs, 0.95).toFixed(1)}s`,
    );
  };
  console.log("\n== results ==");
  table(
    "main",
    results.filter((r) => !r.id.startsWith("s")),
  );
  table(
    "stretch",
    results.filter((r) => r.id.startsWith("s")),
  );
  table("all", results);
  console.log(
    `total cost $${spent.toFixed(4)} (cap $${cap}), model ${model}, runs per question ${runs}`,
  );
  console.log(
    `failures: ${
      results
        .filter((r) => !r.pass)
        .map((r) => `${r.id}#${r.run}`)
        .join(" ") || "none"
    }`,
  );
  console.log(`log: ${log}`);
}
