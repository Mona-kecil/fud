import { jakartaDate } from "../domain/spendingRules";
import { limits } from "./ai-usage";
import type { Env } from "./env";
import { HttpError } from "./errors";
import { latencyBounds, sizeBounds, sampleEvery } from "./metrics";

type Hour = {
  endpoint: string;
  samples: number;
  errors: number;
  rowsRead: number;
  rowsWritten: number;
  queries: number;
  bytes: number;
  latency: string;
  sizes: string;
};

function percentile(rows: Hour[], field: "latency" | "sizes", fraction: number) {
  const bounds = field === "latency" ? latencyBounds : sizeBounds;
  const histogram = Array<number>(bounds.length + 1).fill(0);
  for (const row of rows) {
    const bins: Record<string, number> = JSON.parse(row[field]);
    for (const [index, count] of Object.entries(bins)) histogram[Number(index)] += count;
  }
  let needed = Math.ceil(histogram.reduce((a, b) => a + b, 0) * fraction);
  if (!needed) return null;
  for (const [i, count] of histogram.entries()) {
    needed -= count;
    if (needed <= 0) return bounds[i] ?? -bounds.at(-1)!;
  }
  return null;
}

export async function operations(env: Env, userId: string) {
  if (!env.FUD_OPERATOR_IDS?.split(",").some((id) => id.trim() === userId))
    throw new HttpError(404, "Record not found.");
  const now = Date.now();
  const day = jakartaDate(now);
  const since = Math.floor(now / 3600000) - 23;
  const [metrics, gmail, usage, integrity] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM apiMetrics WHERE hour BETWEEN ? AND ?").bind(since, since + 23),
    env.DB.prepare(
      `SELECT COUNT(*) AS connections,COUNT(*) FILTER(WHERE lastError IS NOT NULL) AS errors,
      COUNT(*) FILTER(WHERE runId IS NOT NULL) AS running,
      COUNT(*) FILTER(WHERE syncedThrough<?) AS late,
      MIN(syncedThrough) AS oldest FROM gmailConnections`,
    ).bind(now - 75 * 60000),
    env.DB.prepare(
      `SELECT feature,SUM(priced) AS priced,SUM(nanoUsd) AS nanoUsd,SUM(calls) AS calls,SUM(calls) FILTER(WHERE day=?1) AS today,SUM(failed) AS failed,
        SUM(calls-completed-failed) AS unsettled,SUM(measured) AS measured,SUM(prompt) AS prompt,
        SUM(completion) AS completion,SUM(cached) AS cached,SUM(cacheMeasured) AS cacheMeasured
        FROM aiUsage WHERE day BETWEEN ?2 AND ?1 GROUP BY feature`,
    ).bind(day, day.slice(0, 7) + "-01"),
    env.DB.prepare(
      "SELECT COALESCE(SUM(checks),0) AS checks, COALESCE(SUM(repairs),0) AS repairs FROM homeChecks WHERE hour BETWEEN ? AND ?",
    ).bind(since, since + 23),
  ]);
  const routes = ["home", "changes", "dashboard", "gmail", "history"].map((endpoint) => {
    const rows = (metrics.results as Hour[]).filter((row) => row.endpoint === endpoint);
    const sum = (field: "samples" | "errors" | "queries" | "rowsRead" | "rowsWritten") =>
      rows.reduce((n, row) => n + row[field], 0);
    return {
      endpoint,
      samples: sum("samples"),
      errors: sum("errors"),
      queries: sum("queries"),
      rowsRead: sum("rowsRead"),
      rowsWritten: sum("rowsWritten"),
      p50: percentile(rows, "latency", 0.5),
      p95: percentile(rows, "latency", 0.95),
      bytes95: percentile(rows, "sizes", 0.95),
    };
  });
  return {
    now,
    since: since * 3600000,
    every: sampleEvery(env),
    routes,
    integrity: integrity.results[0],
    gmail: gmail.results[0],
    usage: usage.results,
    limits: limits(env),
  };
}

export async function pruneOperations(env: Env) {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM homeChecks WHERE hour<?").bind(Math.floor(now / 3600000) - 24 * 30),
    env.DB.prepare("DELETE FROM apiMetrics WHERE hour<?").bind(Math.floor(now / 3600000) - 24 * 30),
    env.DB.prepare("DELETE FROM aiUsage WHERE day<?").bind(jakartaDate(now - 90 * 86400000)),
  ]);
}
