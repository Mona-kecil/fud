import { apiEndpoints, backgroundJobs } from "../domain/operations";
import { jakartaDate } from "../domain/spendingRules";
import { limits } from "./ai-usage";
import type { Env } from "./env";
import { HttpError } from "./errors";
import { chatLatencyBounds, latencyBounds, sizeBounds, sampleEvery } from "./metrics";

type Hour = {
  hour: number;
  endpoint: string;
  samples: number;
  errors: number;
  limited: number;
  rowsRead: number;
  rowsWritten: number;
  queries: number;
  latency: string;
  sizes: string;
};
type JobHour = { hour: number; job: string; completed: number; failed: number };
const hourMs = 3600000;

function percentile(rows: Hour[], field: "latency" | "sizes", bounds: number[], fraction: number) {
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

export async function operations(env: Env, userId: string, hours = 24) {
  if (!env.FUD_OPERATOR_IDS?.split(",").some((id) => id.trim() === userId))
    throw new HttpError(404, "Record not found.");
  const now = Date.now();
  const day = jakartaDate(now);
  const last = Math.floor(now / hourMs);
  const since = last - hours + 1;
  const monthStart = day.slice(0, 7) + "-01";
  const [metrics, gmail, usage, integrity, aiDaily, jobs] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM apiMetrics WHERE hour BETWEEN ? AND ? ORDER BY hour").bind(
      since,
      last,
    ),
    env.DB.prepare(
      `SELECT COUNT(*) AS connections,COUNT(*) FILTER(WHERE lastError IS NOT NULL) AS errors,
      COUNT(*) FILTER(WHERE lastError='reconnect') AS reconnect,
      COUNT(*) FILTER(WHERE runId IS NOT NULL) AS running,
      COUNT(*) FILTER(WHERE syncedThrough<?) AS late,
      MAX(lastImportedAt) AS latest,MIN(syncedThrough) AS oldest FROM gmailConnections`,
    ).bind(now - 75 * 60000),
    env.DB.prepare(
      `SELECT feature,SUM(priced) AS priced,SUM(nanoUsd) AS nanoUsd,SUM(calls) AS calls,SUM(calls) FILTER(WHERE day=?1) AS today,SUM(failed) AS failed,
        SUM(calls-completed-failed) AS unsettled,SUM(measured) AS measured,SUM(prompt) AS prompt,
        SUM(completion) AS completion,SUM(cached) AS cached,SUM(cacheMeasured) AS cacheMeasured
        FROM aiUsage WHERE day BETWEEN ?2 AND ?1 GROUP BY feature`,
    ).bind(day, monthStart),
    env.DB.prepare(
      "SELECT COALESCE(SUM(checks),0) AS checks, COALESCE(SUM(repairs),0) AS repairs FROM homeChecks WHERE hour BETWEEN ? AND ?",
    ).bind(since, last),
    env.DB.prepare(
      `SELECT day,feature,SUM(calls) AS calls,SUM(priced) AS priced,SUM(nanoUsd) AS nanoUsd,SUM(failed) AS failed
      FROM aiUsage WHERE day BETWEEN ? AND ? GROUP BY day,feature ORDER BY day,feature`,
    ).bind(monthStart, day),
    env.DB.prepare("SELECT * FROM backgroundMetrics WHERE hour BETWEEN ? AND ? ORDER BY hour").bind(
      since,
      last,
    ),
  ]);
  const routes = apiEndpoints.map((endpoint) => {
    const rows = (metrics.results as Hour[]).filter((row) => row.endpoint === endpoint);
    const latency = endpoint === "chat" ? chatLatencyBounds : latencyBounds;
    const sum = (
      field: "samples" | "errors" | "limited" | "queries" | "rowsRead" | "rowsWritten",
    ) => rows.reduce((n, row) => n + row[field], 0);
    return {
      endpoint,
      samples: sum("samples"),
      errors: sum("errors"),
      limited: sum("limited"),
      queries: sum("queries"),
      rowsRead: sum("rowsRead"),
      rowsWritten: sum("rowsWritten"),
      p50: percentile(rows, "latency", latency, 0.5),
      p95: percentile(rows, "latency", latency, 0.95),
      bytes95: percentile(rows, "sizes", sizeBounds, 0.95),
      hours: rows.map((row) => ({
        at: row.hour * hourMs,
        samples: row.samples,
        errors: row.errors,
        limited: row.limited,
        p95: percentile([row], "latency", latency, 0.95),
      })),
    };
  });
  const background = backgroundJobs.map((job) => {
    const range = (jobs.results as JobHour[]).filter((row) => row.job === job);
    const lastFailure = range.filter((row) => row.failed > 0).at(-1)?.hour;
    return {
      job,
      completed: range.reduce((sum, row) => sum + row.completed, 0),
      failed: range.reduce((sum, row) => sum + row.failed, 0),
      lastFailure: lastFailure === undefined ? null : lastFailure * hourMs,
    };
  });
  return {
    now,
    since: since * hourMs,
    day,
    every: sampleEvery(env),
    routes,
    integrity: integrity.results[0],
    gmail: gmail.results[0],
    usage: usage.results,
    aiDaily: aiDaily.results,
    background,
    limits: limits(env),
  };
}

export async function pruneOperations(env: Env) {
  const now = Date.now();
  const cutoff = Math.floor(now / hourMs) - 24 * 30;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM chatTurns WHERE expiresAt<=?").bind(now),
    env.DB.prepare("DELETE FROM homeChecks WHERE hour<?").bind(cutoff),
    env.DB.prepare("DELETE FROM apiMetrics WHERE hour<?").bind(cutoff),
    env.DB.prepare("DELETE FROM backgroundMetrics WHERE hour<?").bind(cutoff),
    env.DB.prepare("DELETE FROM aiUsage WHERE day<?").bind(jakartaDate(now - 90 * 86400000)),
  ]);
}
