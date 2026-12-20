import type { D1Database, ExecutionContext } from "@cloudflare/workers-types";
import {
  analyticsId,
  defaultPosthogHost,
  posthogBatch,
  type AnalyticsEvent,
  type StampedEvent,
} from "../domain/analytics";

type AnalyticsEnv = {
  DB: D1Database;
  POSTHOG_KEY?: string;
  POSTHOG_HOST?: string;
  ANALYTICS_ID_SECRET?: string;
};

export type Track = (event: AnalyticsEvent) => void;

export const ignoreEvents: Track = () => {};

// One collector serves one request or one queue run. It holds events in memory until
// `flush`, so the work that fires them never waits on PostHog.
export class Analytics {
  private readonly queue: { userId: string; at: number; event: AnalyticsEvent }[] = [];

  constructor(private readonly env: AnalyticsEnv) {}

  for(userId: string): Track {
    // Without a key or secret nothing is stored, so local runs and tests stay silent.
    if (!this.env.POSTHOG_KEY || !this.env.ANALYTICS_ID_SECRET) return ignoreEvents;
    return (event) => void this.queue.push({ userId, at: Date.now(), event });
  }

  async flush(): Promise<void> {
    const queued = this.queue.splice(0);
    const { POSTHOG_KEY: key, ANALYTICS_ID_SECRET: secret } = this.env;
    if (queued.length === 0 || !key || !secret) return;
    try {
      const userIds = [...new Set(queued.map(({ userId }) => userId))];
      const { results: optedOut } = await this.env.DB.prepare(
        "SELECT userId FROM ownerAnalytics WHERE enabled = 0 AND userId IN (SELECT value FROM json_each(?))",
      )
        .bind(JSON.stringify(userIds))
        .all<{ userId: string }>();
      const silent = new Set(optedOut.map(({ userId }) => userId));
      const ids = new Map(
        await Promise.all(
          userIds
            .filter((userId) => !silent.has(userId))
            .map(async (userId) => [userId, await analyticsId(secret, userId)] as const),
        ),
      );
      const events = queued.flatMap(({ userId, at, event }): StampedEvent[] => {
        const distinctId = ids.get(userId);
        return distinctId ? [{ distinctId, at, event }] : [];
      });
      if (events.length === 0) return;
      const host = (this.env.POSTHOG_HOST || defaultPosthogHost).replace(/\/+$/, "");
      const response = await fetch(`${host}/batch/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(posthogBatch(key, events)),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) console.error("fud_analytics_failed");
    } catch {
      console.error("fud_analytics_failed");
    }
  }

  // Sends after the response, so a slow PostHog never holds a request open.
  // An MCP tool can still run when its Response returns, so send once the body ends.
  afterBody(response: Response, ctx: Pick<ExecutionContext, "waitUntil"> | undefined): Response {
    if (!response.body) return response;
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>({
      flush: () => this.flushAfter(ctx),
    });
    response.body.pipeTo(writable).catch(() => {});
    return new Response(readable, response);
  }

  async flushAfter(ctx: Pick<ExecutionContext, "waitUntil"> | undefined) {
    if (ctx) ctx.waitUntil(this.flush());
    else await this.flush();
  }
}

export async function setAnalytics(db: D1Database, userId: string, enabled: boolean) {
  await db
    .prepare(
      "INSERT INTO ownerAnalytics (userId, enabled) VALUES (?, ?) ON CONFLICT (userId) DO UPDATE SET enabled = excluded.enabled",
    )
    .bind(userId, Number(enabled))
    .run();
}

export async function readAnalytics(db: D1Database, userId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT enabled FROM ownerAnalytics WHERE userId = ?")
    .bind(userId)
    .first<{ enabled: number }>();
  return row === null || row.enabled === 1;
}
