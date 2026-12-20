import type { ExecutionContext, MessageBatch } from "@cloudflare/workers-types";
import { withSentry } from "@sentry/cloudflare";
import { z } from "zod";
import { readGmailSettings } from "../domain/gmail";
import { groups } from "../domain/groups";
import { clientEvent } from "../domain/analytics";
import { deleteTransactionInput } from "../domain/ingestion";
import { readPreferencesInput } from "../domain/preferences";
import { isMonth, validateToday } from "../domain/spendingRules";
import { stagingOrigin } from "../domain/staging";
import { Analytics, readAnalytics, setAnalytics } from "./analytics";
import { requireOwner } from "./auth";
import type { Env, Job } from "./env";
import { HttpError } from "./errors";
import {
  beginGmail,
  disconnectGmail,
  finishGmail,
  gmailStatus,
  importGmailPage,
  requestGmailImport,
  requestGmailSync,
  resumeGmail,
} from "./gmail";
import { GoogleError } from "./google";
import { GroupChanges } from "./group-changes";
import { checkHome } from "./home-check";
import { homeResponse } from "./home-response";
import { pruneStaleDrafts } from "./ingestion";
import { Ledger } from "./ledger";
import { mcp } from "./mcp";
import { receiveMediaUpload } from "./media-ingest";
import { downloadReport } from "./reports";
import { backfillPayeeGroups } from "./payee-ai";
import { deliverAlert, resumeAlerts } from "./push";
import { identify, reportError, sentryOptions } from "./sentry";
import { policySettings, restorePolicy } from "./spending-policy";

async function body(request: Request): Promise<Record<string, unknown>> {
  if (request.headers.get("Content-Type")?.split(";")[0] !== "application/json")
    throw new HttpError(415, "Use JSON for this request.");
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, "Missing request.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8192) {
        await reader.cancel();
        throw new HttpError(413, "Request is too large.");
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (typeof value !== "object" || value === null || Array.isArray(value))
      throw new HttpError(400, "Invalid request.");
    return Object.fromEntries(Object.entries(value));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "Invalid request.");
  } finally {
    reader.releaseLock();
  }
}

function fields(input: Record<string, unknown>, names: string[]) {
  if (Object.keys(input).some((key) => !names.includes(key)))
    throw new HttpError(400, "Invalid request.");
}

function text(value: unknown, maximum = 200): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum)
    throw new HttpError(400, "Invalid request.");
  return value;
}

function date(value: string | null) {
  if (value === null) throw new HttpError(400, "Choose a date.");
  try {
    validateToday(value);
  } catch {
    throw new HttpError(400, "Choose a valid date.");
  }
  return value;
}

async function route(request: Request, env: Env, analytics: Analytics) {
  const owner = await requireOwner(request, env);
  await identify(env, owner.userId);
  const track = analytics.for(owner.userId);
  const url = new URL(request.url);
  const ledger = new Ledger(env.DB, owner.userId, track);
  if (request.method === "GET") {
    if (url.pathname === "/history") return ledger.history(date(url.searchParams.get("today")));
    if (url.pathname === "/home")
      return homeResponse(
        env,
        owner.userId,
        date(url.searchParams.get("today")),
        url.searchParams.get("revision"),
      );
    if (url.pathname === "/dashboard") {
      const month = url.searchParams.get("month");
      const today = date(url.searchParams.get("today"));
      if (month === null || !isMonth(month)) throw new HttpError(400, "Choose a valid month.");
      return {
        ...(await ledger.dashboard(month, today)),
        publicKey: env.VAPID_PUBLIC_KEY || null,
      };
    }
    if (url.pathname === "/payee")
      return ledger.payee(text(url.searchParams.get("name")), date(url.searchParams.get("today")));
    if (url.pathname === "/gmail") return gmailStatus(env, owner);
    if (url.pathname === "/analytics")
      return { enabled: await readAnalytics(env.DB, owner.userId) };
    if (url.pathname === "/ai")
      return {
        ...(await new GroupChanges(env.DB, owner.userId).settings()),
        ...(await policySettings(env.DB, owner.userId)),
        mcpUrl: env.MCP_RESOURCE_URL ?? null,
      };
    throw new HttpError(404, "Record not found.");
  }
  if (request.method !== "POST") throw new HttpError(405, "Use GET or POST.");
  const input = await body(request);
  if (url.pathname === "/ai/reset-rules" || url.pathname === "/ai/undo-rules") {
    const parsed = z.strictObject({ expectedRevision: z.int().positive() }).safeParse(input);
    if (!parsed.success) throw new HttpError(400, "Choose the current revision.");
    return restorePolicy(
      env.DB,
      owner.userId,
      parsed.data.expectedRevision,
      url.pathname === "/ai/reset-rules" ? "reset" : "undo",
    );
  }
  if (url.pathname === "/ai/access") {
    const parsed = z
      .strictObject({
        consentId: z.string().min(1).max(200),
        access: z.enum(["read", "write", "revoked"]),
        allowRules: z.boolean().optional(),
        generation: z.int().nonnegative().optional(),
      })
      .safeParse(input);
    if (
      !parsed.success ||
      (parsed.data.allowRules !== undefined && parsed.data.generation === undefined)
    )
      throw new HttpError(400, "Choose an AI connection and access level.");
    await new GroupChanges(env.DB, owner.userId).setAccess(
      parsed.data.consentId,
      parsed.data.access,
      parsed.data.allowRules,
      parsed.data.generation,
    );
    return { saved: true };
  }
  if (url.pathname === "/ai/undo") {
    const parsed = z.strictObject({ id: z.string().uuid() }).safeParse(input);
    if (!parsed.success) throw new HttpError(400, "Choose a category change.");
    return new GroupChanges(env.DB, owner.userId).undo(parsed.data.id);
  }
  if (url.pathname === "/transaction/delete") {
    const parsed = deleteTransactionInput.safeParse(input);
    if (!parsed.success) throw new HttpError(400, "Choose a transaction.");
    return ledger.deleteTransaction(parsed.data.id);
  }
  if (url.pathname === "/preferences") {
    const preferences = readPreferencesInput(input);
    if (preferences === null) throw new HttpError(400, "Choose Groups.");
    return ledger.savePreferences(preferences);
  }
  if (url.pathname === "/payee-group") {
    fields(input, ["counterparty", "group", "onlyUnassigned"]);
    const counterparty = text(input.counterparty);
    const group = input.group === null ? null : groups.find(({ id }) => id === input.group)?.id;
    if (group === undefined) throw new HttpError(400, "Choose a Group.");
    if (input.onlyUnassigned !== undefined && input.onlyUnassigned !== true)
      throw new HttpError(400, "Invalid request.");
    const id = await ledger.setPayeeGroup({
      counterparty,
      group,
      ...(input.onlyUnassigned ? { onlyUnassigned: true as const } : {}),
    });
    return { saved: true, id };
  }
  if (url.pathname === "/repeating-end") {
    fields(input, ["counterparty", "currency", "lastPaidAt"]);
    const counterparty = text(input.counterparty);
    const currency = text(input.currency, 3);
    if (
      !/^[A-Z]{3}$/.test(currency) ||
      typeof input.lastPaidAt !== "number" ||
      !Number.isSafeInteger(input.lastPaidAt) ||
      input.lastPaidAt < 0 ||
      input.lastPaidAt > 8.64e15
    )
      throw new HttpError(400, "Choose a valid Repeating Payment.");
    await ledger.endRepeatingPayment({ counterparty, currency, lastPaidAt: input.lastPaidAt });
    return { saved: true };
  }
  if (url.pathname === "/event") {
    const parsed = clientEvent.safeParse(input);
    if (!parsed.success) throw new HttpError(400, "Invalid request.");
    track(parsed.data);
    return { saved: true };
  }
  if (url.pathname === "/analytics") {
    const parsed = z.strictObject({ enabled: z.boolean() }).safeParse(input);
    if (!parsed.success) throw new HttpError(400, "Invalid request.");
    await setAnalytics(env.DB, owner.userId, parsed.data.enabled);
    return { saved: true };
  }
  if (url.pathname === "/push/subscribe") {
    fields(input, ["endpoint", "p256dh", "auth"]);
    const subscription = {
      endpoint: text(input.endpoint, 4096),
      p256dh: text(input.p256dh, 256),
      auth: text(input.auth, 256),
    };
    let endpoint: URL;
    try {
      endpoint = new URL(subscription.endpoint);
    } catch {
      throw new HttpError(400, "Use a valid notification subscription.");
    }
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password)
      throw new HttpError(400, "Use a valid notification subscription.");
    await ledger.subscribe(subscription);
    track({ name: "alerts_turned_on" });
    return { saved: true };
  }
  if (url.pathname === "/push/unsubscribe") {
    fields(input, ["endpoint"]);
    const removed = await ledger.unsubscribe(text(input.endpoint, 4096));
    // Signing out removes the device's registration too. That is not the Owner's choice.
    if (removed && !url.searchParams.has("release")) track({ name: "alerts_turned_off" });
    return { saved: true };
  }
  if (url.pathname === "/gmail/connect") {
    const settings = readGmailSettings(input);
    if (!settings) throw new HttpError(400, "Choose receipt sources and a history window.");
    return beginGmail(env, owner, settings);
  }
  if (url.pathname === "/gmail/callback") {
    fields(input, ["code", "state", "error"]);
    const state = text(input.state, 128);
    if (!/^[a-z\d_-]{43}$/i.test(state))
      throw new HttpError(400, "Gmail connection expired. Start again.");
    return finishGmail(
      env,
      owner,
      {
        state,
        ...(input.code === undefined ? {} : { code: text(input.code, 4096) }),
        ...(input.error === undefined ? {} : { error: text(input.error, 200) }),
      },
      track,
    );
  }
  if (url.pathname === "/gmail/sync") {
    fields(input, []);
    return requestGmailSync(env, owner);
  }
  if (url.pathname === "/gmail/import") {
    fields(input, []);
    return requestGmailImport(env, owner);
  }
  if (url.pathname === "/gmail/disconnect") {
    fields(input, []);
    return disconnectGmail(env, owner, track);
  }
  throw new HttpError(404, "Record not found.");
}

async function respond(
  request: Request,
  env: Env,
  ctx: ExecutionContext | undefined,
  analytics: Analytics,
): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path.startsWith("/reports/")) return downloadReport(request, env);
  if (path.startsWith("/media/")) return receiveMediaUpload(request, env);
  if (
    path === "/mcp" ||
    path === "/mcp/media" ||
    path === "/.well-known/oauth-protected-resource" ||
    path === "/.well-known/oauth-protected-resource/mcp"
  )
    return mcp(request, env, analytics, ctx);
  const headers = {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  };
  try {
    const data = await route(request, env, analytics);
    if (data instanceof Response) return data;
    if (
      ctx &&
      env.APP_ORIGIN === stagingOrigin &&
      path === "/home" &&
      !new URL(request.url).searchParams.has("revision")
    ) {
      ctx.waitUntil(maintainStaging(env).catch(() => console.error("fud_schedule_failed")));
    }
    return Response.json(data, { headers });
  } catch (error) {
    if (error instanceof HttpError)
      return Response.json({ error: error.message }, { status: error.status, headers });
    if (error instanceof GoogleError)
      return Response.json(
        {
          error:
            error.code === "reconnect"
              ? "Reconnect Gmail to continue importing."
              : "Gmail could not be reached. Try again.",
        },
        { status: 502, headers },
      );
    // Do not put provider errors, OAuth URLs, email content or credentials in logs/responses.
    // Sentry scrubs the report before it leaves.
    reportError(error);
    console.error("fud_request_failed");
    return Response.json(
      { error: "Your request could not be completed. Try again." },
      { status: 503, headers },
    );
  }
}

const worker = {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    // Events leave after the response, so PostHog never holds a request open.
    const analytics = new Analytics(env);
    try {
      return await respond(request, env, ctx, analytics);
    } finally {
      await analytics.flushAfter(ctx);
    }
  },
  async queue(batch: MessageBatch<Job>, env: Env) {
    for (const message of batch.messages) {
      try {
        const job = message.body;
        await identify(env, job.userId);
        if (job.kind === "gmail") await importGmailPage(env, job.userId, job.connectionId);
        else await deliverAlert(env, job.userId, job.month);
        message.ack();
      } catch (error) {
        reportError(error);
        message.retry();
      }
    }
  },
  async scheduled(controller: { scheduledTime: number } | null, env: Env) {
    const hourly =
      controller !== null &&
      (env.APP_ORIGIN === stagingOrigin ||
        new Date(controller.scheduledTime).getUTCMinutes() === 0);
    const results = await Promise.allSettled([
      resumeGmail(env),
      resumeAlerts(env),
      hourly ? checkHome(env.DB, controller.scheduledTime) : undefined,
      hourly ? pruneStaleDrafts(env.DB, controller.scheduledTime) : undefined,
      hourly ? backfillPayeeGroups(env) : undefined,
    ]);
    for (const result of results) if (result.status === "rejected") reportError(result.reason);
    if (results.some((result) => result.status === "rejected"))
      console.error("fud_schedule_failed");
  },
};

// Staging has no Cron slot. Recover stuck imports on an authenticated open.
async function maintainStaging(env: Env) {
  const now = Date.now();
  const due = await env.DB.prepare("SELECT 1 FROM ownerHomeState WHERE userId=? AND checkedAt<?")
    .bind(env.FUD_STAGING_OWNER_ID, now - 55 * 60_000)
    .first();
  if (due) await worker.scheduled({ scheduledTime: now }, env);
}

export default withSentry(sentryOptions, worker);
