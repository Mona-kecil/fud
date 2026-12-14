import type { D1Database, D1PreparedStatement, D1Result } from "@cloudflare/workers-types";
import type { ApiEndpoint, BackgroundJob } from "../domain/operations";
import type { Env } from "./env";

export const latencyBounds = [10, 25, 50, 75, 99, 100, 150, 200, 300, 500, 750, 1000, 2000, 5000];
export const sizeBounds = [
  32, 64, 100, 200, 512, 768, 1024, 1280, 1536, 1792, 2048, 3072, 4096, 8192, 16384, 65536, 262144,
  1048576,
];

export function sampleEvery(env: Env) {
  const every = Number(env.FUD_SAMPLE_EVERY);
  return Number.isSafeInteger(every) && every > 0 ? every : 10;
}

// D1 first() hides the rows_read metadata.
export function meter(db: D1Database) {
  const stats = { queries: 0, rowsRead: 0, rowsWritten: 0 };
  const original = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
  function count<T>(result: D1Result<T>) {
    stats.queries++;
    stats.rowsRead += result.meta.rows_read;
    stats.rowsWritten += result.meta.rows_written;
    return result;
  }
  function wrap(statement: D1PreparedStatement): D1PreparedStatement {
    const wrapped = new Proxy(statement, {
      get(target, key) {
        if (key === "bind") return (...args: unknown[]) => wrap(target.bind(...args));
        if (key === "all" || key === "run") return async () => count(await target[key]());
        if (key === "first")
          return async (column?: string) => {
            const first = count(await target.all<Record<string, unknown>>()).results[0];
            return (column === undefined ? first : first?.[column]) ?? null;
          };
        return Reflect.get(target, key, target);
      },
    });
    original.set(wrapped, statement);
    return wrapped;
  }
  const database = new Proxy(db, {
    get(target, key) {
      if (key === "prepare") return (sql: string) => wrap(target.prepare(sql));
      if (key === "batch")
        return async (batch: D1PreparedStatement[]) =>
          (await target.batch(batch.map((s) => original.get(s) ?? s))).map(count);
      return Reflect.get(target, key, target);
    },
  });
  return { database, stats };
}

function slot(bounds: number[], value: number) {
  const index = bounds.findIndex((bound) => value <= bound);
  return `$."${index < 0 ? bounds.length : index}"`;
}
const monitored: Readonly<Record<string, ApiEndpoint>> = {
  "GET /home": "home",
  "GET /dashboard": "dashboard",
  "GET /gmail": "gmail",
  "GET /history": "history",
  "POST /ai/chat": "chat",
  "GET /ai/chats": "chats",
};

export function measurement(request: Request, env: Env) {
  const path = new URL(request.url).pathname;
  const route = monitored[request.method + " " + path];
  if (!env.FUD_OPERATOR_IDS?.trim() || !route) return;
  const sampled = Math.random() < 1 / sampleEvery(env);
  const { database, stats } = meter(env.DB);
  const start = Date.now();
  return {
    env: sampled ? { ...env, DB: database } : env,
    async record(status: number, body: string | number) {
      const success = status >= 200 && status < 300;
      if (success ? !sampled : status !== 429 && status < 500) return;
      const latency = Date.now() - start;
      const endpoint = route === "home" && body === '{"unchanged":true}' ? "changes" : route;
      if (!success)
        console.warn({ event: "fud_api_outcome", endpoint, status, durationMs: latency });
      const bytes = !success
        ? 0
        : typeof body === "number"
          ? body
          : endpoint === "home"
            ? (
                await new Response(
                  new Blob([body]).stream().pipeThrough(new CompressionStream("gzip")),
                ).arrayBuffer()
              ).byteLength
            : new TextEncoder().encode(body).length;
      const latencySlot =
        endpoint === "chat" ? slot(chatLatencyBounds, latency) : slot(latencyBounds, latency);
      await env.DB.prepare(
        `INSERT INTO apiMetrics(hour,endpoint,samples,errors,rowsRead,rowsWritten,queries,bytes,latency,sizes,limited)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,json_set('{}',?9,?3),json_set('{}',?10,?3),?11)
        ON CONFLICT(hour,endpoint) DO UPDATE SET samples=samples+?3,errors=errors+?4,limited=limited+?11,
          rowsRead=rowsRead+?5,rowsWritten=rowsWritten+?6,queries=queries+?7,bytes=bytes+?8,
          latency=json_set(latency,?9,COALESCE(json_extract(latency,?9),0)+?3),
          sizes=json_set(sizes,?10,COALESCE(json_extract(sizes,?10),0)+?3)`,
      )
        .bind(
          Math.floor(start / 3600000),
          endpoint,
          Number(success),
          Number(status >= 500),
          success ? stats.rowsRead : 0,
          success ? stats.rowsWritten : 0,
          success ? stats.queries : 0,
          bytes,
          latencySlot,
          slot(sizeBounds, bytes),
          Number(status === 429),
        )
        .run();
    },
  };
}

export const chatLatencyBounds = [100, 250, 500, 1000, 2000, 4000, 8000, 15000, 30000, 60000];

export async function recordBackground(
  env: Env,
  job: BackgroundJob,
  failed: boolean,
  start: number,
) {
  if (failed) console.warn({ event: "fud_background_failed", job, durationMs: Date.now() - start });
  if (!env.FUD_OPERATOR_IDS?.trim()) return;
  await env.DB.prepare(
    `INSERT INTO backgroundMetrics(hour,job,completed,failed) VALUES (?,?,?,?)
      ON CONFLICT(hour,job) DO UPDATE SET completed=completed+excluded.completed,failed=failed+excluded.failed`,
  )
    .bind(Math.floor(start / 3600000), job, Number(!failed), Number(failed))
    .run();
}
