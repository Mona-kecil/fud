import { formatWhatsAppReport, type ExportPeriod } from "../domain/export";
import { latestDueThrough } from "../domain/reportSchedule";
import type { Env, Job } from "./env";
import { Ledger } from "./ledger";
import type { McpOwner } from "./mcp-auth";

export type ReportJob = Extract<Job, { kind: "report" }>;

const periods: readonly ExportPeriod[] = ["weekly", "biweekly", "monthly"];
// A claim whose job vanished (failed enqueue, exhausted retries) frees itself after this long.
const claimLeaseMs = 60 * 60_000;
const webhookTimeoutMs = 10_000;

function webhook(env: Env) {
  const { NOURIDE_WEBHOOK_URL: url, NOURIDE_WEBHOOK_SECRET: secret } = env;
  return url && secret ? { url, secret } : null;
}

export async function setReportSchedule(
  env: Env,
  caller: McpOwner,
  generation: number,
  period: ExportPeriod,
  enabled: boolean,
  now = Date.now(),
) {
  if (!enabled) {
    await env.DB.prepare("DELETE FROM reportSchedules WHERE userId = ? AND period = ?")
      .bind(caller.userId, period)
      .run();
  } else {
    // A new schedule starts at the latest due report so enabling never sends last week's.
    await env.DB.prepare(
      `INSERT INTO reportSchedules (userId, period, consentId, clientId, grantGeneration, lastSentThrough, createdAt, updatedAt)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
       ON CONFLICT (userId, period) DO UPDATE SET
         consentId = excluded.consentId, clientId = excluded.clientId,
         grantGeneration = excluded.grantGeneration, updatedAt = excluded.updatedAt`,
    )
      .bind(
        caller.userId,
        period,
        caller.consentId,
        caller.clientId,
        generation,
        latestDueThrough(period, now),
        now,
      )
      .run();
  }
  return { period, enabled, deliveryConfigured: webhook(env) !== null };
}

export async function listReportSchedules(env: Env, userId: string) {
  const { results } = await env.DB.prepare(
    "SELECT period, lastSentThrough FROM reportSchedules WHERE userId = ? ORDER BY period",
  )
    .bind(userId)
    .all<{ period: ExportPeriod; lastSentThrough: string | null }>();
  return { schedules: results, deliveryConfigured: webhook(env) !== null };
}

export async function enqueueDueReports(env: Env, now = Date.now()): Promise<void> {
  if (webhook(env) === null) return;
  const { results } = await env.DB.prepare(
    "SELECT userId, period, lastSentThrough FROM reportSchedules",
  ).all<{ userId: string; period: ExportPeriod; lastSentThrough: string | null }>();
  for (const { userId, period, lastSentThrough } of results) {
    if (!periods.includes(period)) continue;
    const through = latestDueThrough(period, now);
    if (lastSentThrough !== null && lastSentThrough >= through) continue;
    // The conditional UPDATE lets exactly one cron run claim each report.
    const claimed = await env.DB.prepare(
      `UPDATE reportSchedules SET queuedThrough = ?3, queuedAt = ?4
       WHERE userId = ?1 AND period = ?2
         AND (lastSentThrough IS NULL OR lastSentThrough < ?3)
         AND (queuedThrough IS NULL OR queuedThrough < ?3 OR queuedAt < ?5)
       RETURNING period`,
    )
      .bind(userId, period, through, now, now - claimLeaseMs)
      .first();
    if (claimed !== null) await env.JOBS.send({ kind: "report", userId, period, through });
  }
}

async function sign(secret: string, timestamp: number, body: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${body}`),
  );
  return [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Throws on a failed delivery so the queue retries. Returns when the job needs no retry.
export async function deliverReport(env: Env, job: ReportJob, now = Date.now()): Promise<void> {
  const target = webhook(env);
  if (target === null) return;
  const { userId, period, through } = job;
  const schedule = await env.DB.prepare(
    "SELECT consentId, clientId, grantGeneration, lastSentThrough FROM reportSchedules WHERE userId = ? AND period = ?",
  )
    .bind(userId, period)
    .first<{
      consentId: string;
      clientId: string;
      grantGeneration: number;
      lastSentThrough: string | null;
    }>();
  if (schedule === null) return;
  if (schedule.lastSentThrough !== null && schedule.lastSentThrough >= through) return;
  const grant = await env.DB.prepare(
    "SELECT 1 FROM mcpGrants WHERE userId = ? AND consentId = ? AND clientId = ? AND generation = ? AND access IN ('read', 'write')",
  )
    .bind(userId, schedule.consentId, schedule.clientId, schedule.grantGeneration)
    .first();
  if (grant === null) {
    await env.DB.prepare("DELETE FROM reportSchedules WHERE userId = ? AND period = ?")
      .bind(userId, period)
      .run();
    return;
  }
  const report = await new Ledger(env.DB, userId).exportReport({ period, anchorDate: through });
  const body = JSON.stringify({
    ownerId: userId,
    period,
    from: report.from,
    through: report.through,
    whatsapp: formatWhatsAppReport(report),
    report,
  });
  const timestamp = Math.floor(now / 1000);
  const response = await fetch(target.url, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(webhookTimeoutMs),
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": `report:${userId}:${period}:${through}`,
      "X-Fud-Signature": `t=${timestamp},v1=${await sign(target.secret, timestamp, body)}`,
    },
    body,
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error("report_delivery_failed");
  await env.DB.prepare(
    "UPDATE reportSchedules SET lastSentThrough = ?3, queuedThrough = NULL, queuedAt = NULL WHERE userId = ?1 AND period = ?2 AND (lastSentThrough IS NULL OR lastSentThrough < ?3)",
  )
    .bind(userId, period, through)
    .run();
}
