import type { D1Database, D1PreparedStatement, D1Result } from "@cloudflare/workers-types";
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

// Only the read routes below use this adapter. D1 first() hides the rows_read metadata.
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
export function measurement(request: Request, env: Env) {
  const url = new URL(request.url);
  if (
    !env.FUD_OPERATOR_IDS?.trim() ||
    request.method !== "GET" ||
    !["/home", "/dashboard", "/gmail", "/history"].includes(url.pathname)
  )
    return;
  const sampled = Math.random() < 1 / sampleEvery(env);
  const { database, stats } = meter(env.DB);
  const start = Date.now();
  return {
    env: sampled ? { ...env, DB: database } : env,
    async record(status: number, body: string) {
      if (!sampled && status < 500) return;
      const latency = Date.now() - start;
      const home = url.pathname === "/home";
      const endpoint = home && body === '{"unchanged":true}' ? "changes" : url.pathname.slice(1);
      const success = Number(status >= 200 && status < 300);
      const bytes = !success
        ? 0
        : home && endpoint === "home"
          ? (
              await new Response(
                new Blob([body]).stream().pipeThrough(new CompressionStream("gzip")),
              ).arrayBuffer()
            ).byteLength
          : new TextEncoder().encode(body).length;
      await env.DB.prepare(
        `INSERT INTO apiMetrics(hour,endpoint,samples,errors,rowsRead,rowsWritten,queries,bytes,latency,sizes)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,json_set('{}',?9,?3),json_set('{}',?10,?3))
        ON CONFLICT(hour,endpoint) DO UPDATE SET samples=samples+?3,errors=errors+?4,
          rowsRead=rowsRead+?5,rowsWritten=rowsWritten+?6,queries=queries+?7,bytes=bytes+?8,
          latency=json_set(latency,?9,COALESCE(json_extract(latency,?9),0)+?3),
          sizes=json_set(sizes,?10,COALESCE(json_extract(sizes,?10),0)+?3)`,
      )
        .bind(
          Math.floor(start / 3600000),
          endpoint,
          success,
          Number(status >= 500),
          success * stats.rowsRead,
          success * stats.rowsWritten,
          success * stats.queries,
          bytes,
          slot(latencyBounds, latency),
          slot(sizeBounds, bytes),
        )
        .run();
    },
  };
}
