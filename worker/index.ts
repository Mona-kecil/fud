import { stagingOrigin } from "../domain/staging";
import { checkHome } from "./home-check";
import { homeResponse } from "./home-response";
import { policySettings, restorePolicy } from "./spending-policy";
import { measurement, recordBackground } from "./metrics";
import { operationsHours } from "../domain/operations";
import { operations, pruneOperations } from "./operations";
import type { ExecutionContext, MessageBatch } from "@cloudflare/workers-types";
import {
  exportFormat,
  exportPeriod,
  formatCsvReport,
  formatSvgCard,
  formatWhatsAppReport,
} from "../domain/export";
import { groups } from "../domain/groups";
import { readGmailSettings } from "../domain/gmail";
import {
  commitDraftInput,
  draftInput,
  draftStatus,
  draftUpdateInput,
  rejectDraftInput,
} from "../domain/ingestion";
import { readPreferencesInput } from "../domain/preferences";
import { isMonth, jakartaDate, validateToday } from "../domain/spendingRules";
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
  setReceiptAi,
  resumeGmail,
} from "./gmail";
import { GoogleError } from "./google";
import { Ingestion } from "./ingestion";
import { Ledger } from "./ledger";
import { ingestMediaUpload } from "./media-ingest";
import { deliverAlert, resumeAlerts } from "./push";
import { GroupChanges } from "./group-changes";
import { agentConfig } from "./sumopod";
import { chat, history, removeChat } from "./chat";
import { askAgent } from "./agent";
import { askAccess, readAskMode, setAskAccess } from "./ask-access";
import {
  merchantAvailable,
  merchantAccess,
  setMerchantAccess,
  enqueueMerchants,
  processMerchants,
  suggestCategory,
} from "./merchants";
import { mcp } from "./mcp";
import { z } from "zod";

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

async function route(
  request: Request,
  env: Env,
  headers: Record<string, string>,
  recordChat?: (status: number, bytes: number) => void,
) {
  const owner = await requireOwner(request, env);
  const url = new URL(request.url);
  const ledger = new Ledger(env.DB, owner.userId);
  const ingestion = new Ingestion(env.DB, owner.userId);
  if (request.method === "GET") {
    if (url.pathname === "/ai/chats") return history(env, owner.userId, url);
    if (url.pathname === "/history") return ledger.history(date(url.searchParams.get("today")));
    if (url.pathname === "/operations")
      return operations(env, owner.userId, operationsHours(url.searchParams.get("hours")));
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
        agentAvailable: !!agentConfig(env, owner.userId),
        askMode: await readAskMode(env.DB, owner.userId),
        merchantAvailable: merchantAvailable(env, owner.userId),
      };
    }
    if (url.pathname === "/payee")
      return ledger.payee(text(url.searchParams.get("name")), date(url.searchParams.get("today")));
    if (url.pathname === "/gmail") return gmailStatus(env, owner);
    if (url.pathname === "/ai")
      return {
        ...(await new GroupChanges(env.DB, owner.userId).settings()),
        ...(await policySettings(env.DB, owner.userId)),
        merchants: await merchantAccess(env, owner.userId),
        ask: await askAccess(env, owner.userId),
        mcpUrl: env.MCP_RESOURCE_URL ?? null,
      };
    if (url.pathname === "/ingest/drafts") {
      const parsedStatus = draftStatus.safeParse(url.searchParams.get("status") ?? "draft");
      if (!parsedStatus.success) throw new HttpError(400, "Choose a valid draft status.");
      return { drafts: await ingestion.listDrafts({ status: parsedStatus.data }) };
    }
    if (url.pathname === "/export") {
      const parsedPeriod = exportPeriod.safeParse(url.searchParams.get("period") ?? "monthly");
      if (!parsedPeriod.success) throw new HttpError(400, "Choose weekly, biweekly, or monthly.");
      const parsedFormat = exportFormat.safeParse(url.searchParams.get("format") ?? "json");
      if (!parsedFormat.success) throw new HttpError(400, "Choose whatsapp, csv, json, or svg.");
      const anchorParam = url.searchParams.get("date");
      const anchorDate = anchorParam ? date(anchorParam) : jakartaDate(Date.now());
      const report = await ledger.exportReport({ period: parsedPeriod.data, anchorDate });
      if (parsedFormat.data === "json") return report;
      const filename = `fud-${report.period}-${report.through}`;
      if (parsedFormat.data === "whatsapp") {
        return new Response(formatWhatsAppReport(report), {
          headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" },
        });
      }
      if (parsedFormat.data === "csv") {
        return new Response(formatCsvReport(report), {
          headers: {
            ...headers,
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="${filename}.csv"`,
          },
        });
      }
      return new Response(formatSvgCard(report), {
        headers: {
          ...headers,
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Content-Disposition": `inline; filename="${filename}.svg"`,
        },
      });
    }
    throw new HttpError(404, "Record not found.");
  }
  if (request.method !== "POST") throw new HttpError(405, "Use GET or POST.");
  if (url.pathname === "/ingest/media") {
    return Response.json(await ingestMediaUpload(request, env, owner.userId), {
      status: 201,
      headers,
    });
  }
  const input = await body(request);
  if (url.pathname === "/ingest/draft") {
    const parsed = draftInput.safeParse(input);
    if (!parsed.success) throw new HttpError(400, "Provide valid transaction draft fields.");
    return ingestion.createDraft(parsed.data);
  }
  if (url.pathname === "/ingest/update") {
    const parsed = draftUpdateInput.safeParse(input);
    if (!parsed.success) throw new HttpError(400, "Provide a valid draft update.");
    return ingestion.updateDraft(parsed.data);
  }
  if (url.pathname === "/ingest/commit") {
    const parsed = commitDraftInput.safeParse(input);
    if (!parsed.success) throw new HttpError(400, "Choose a valid draft to commit.");
    return ingestion.commitDraft(parsed.data.id, {
      allowDuplicate: parsed.data.allowDuplicate,
      groupId: parsed.data.groupId,
    });
  }
  if (url.pathname === "/ingest/reject") {
    const parsed = rejectDraftInput.safeParse(input);
    if (!parsed.success) throw new HttpError(400, "Choose a valid draft to reject.");
    return ingestion.rejectDraft(parsed.data.id);
  }
  if (url.pathname === "/ai/merchants") return setMerchantAccess(env, owner.userId, input);
  if (url.pathname === "/ai/suggest") return suggestCategory(env, owner.userId, input);
  if (url.pathname === "/ai/ask-access") return setAskAccess(env, owner.userId, input);
  if (url.pathname === "/ai/chat-delete") return removeChat(env, owner.userId, input);
  if (url.pathname === "/ai/chat") return chat(env, owner.userId, input, recordChat);
  if (url.pathname === "/ai/ask")
    return askAgent(agentConfig(env, owner.userId), env.DB, owner.userId, input);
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
  if (url.pathname === "/preferences") {
    const preferences = readPreferencesInput(input);
    if (preferences === null) throw new HttpError(400, "Choose valid Groups.");
    return ledger.savePreferences(preferences);
  }
  if (url.pathname === "/payee-group") {
    fields(input, ["counterparty", "group", "onlyUnassigned"]);
    if (input.onlyUnassigned !== undefined && input.onlyUnassigned !== true)
      throw new HttpError(400, "Invalid request.");
    const counterparty = text(input.counterparty);
    const group = input.group === null ? null : groups.find(({ id }) => id === input.group)?.id;
    if (group === undefined) throw new HttpError(400, "Choose a Group.");
    const id = await ledger.setPayeeGroup({
      counterparty,
      group,
      onlyUnassigned: input.onlyUnassigned === true,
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
    return { saved: true };
  }
  if (url.pathname === "/push/unsubscribe") {
    fields(input, ["endpoint"]);
    await ledger.unsubscribe(text(input.endpoint, 4096));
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
    return finishGmail(env, owner, {
      state,
      ...(input.code === undefined ? {} : { code: text(input.code, 4096) }),
      ...(input.error === undefined ? {} : { error: text(input.error, 200) }),
    });
  }
  if (url.pathname === "/gmail/receipt-ai") {
    const parsed = z
      .strictObject({ revision: z.string().uuid(), shareMaskedLayout: z.boolean() })
      .safeParse(input);
    if (!parsed.success) throw new HttpError(400, "Choose a receipt permission.");
    return setReceiptAi(env, owner, parsed.data.revision, parsed.data.shareMaskedLayout);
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
    return disconnectGmail(env, owner);
  }
  throw new HttpError(404, "Record not found.");
}

const worker = {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (
      path === "/mcp" ||
      path === "/mcp/media" ||
      path === "/.well-known/oauth-protected-resource" ||
      path === "/.well-known/oauth-protected-resource/mcp"
    )
      return mcp(request, env);
    const headers = {
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    };
    const metric = measurement(request, env);
    function record(status: number, body: string | number) {
      if (!metric) return;
      const pending = metric.record(status, body).catch(() => console.error("fud_metrics_failed"));
      if (ctx) ctx.waitUntil(pending);
      return pending;
    }
    async function respond(data: unknown, status = 200) {
      const json = JSON.stringify(data);
      const pending = record(status, json);
      if (!ctx) await pending;
      return new Response(json, {
        status,
        headers: { ...headers, "Content-Type": "application/json" },
      });
    }
    try {
      const data = await route(request, metric?.env ?? env, headers, metric ? record : undefined);
      if (data instanceof Response) return data;
      if (
        ctx &&
        env.APP_ORIGIN === stagingOrigin &&
        path === "/home" &&
        !new URL(request.url).searchParams.has("revision")
      ) {
        ctx.waitUntil(maintainStaging(env).catch(() => console.error("fud_schedule_failed")));
      }
      return respond(data);
    } catch (error) {
      if (error instanceof HttpError) return respond({ error: error.message }, error.status);
      if (error instanceof GoogleError)
        return respond(
          {
            error:
              error.code === "reconnect"
                ? "Reconnect Gmail to continue importing."
                : "Gmail could not be reached. Try again.",
          },
          502,
        );
      // Do not put provider errors, OAuth URLs, email content or credentials in logs/responses.
      console.error("fud_request_failed");
      return respond({ error: "Your request could not be completed. Try again." }, 503);
    }
  },
  async queue(batch: MessageBatch<Job>, env: Env) {
    for (const message of batch.messages) {
      const job = message.body;
      const start = Date.now();
      let failed = false;
      try {
        if (job.kind === "gmail") {
          await importGmailPage(env, job.userId, job.connectionId);
          await enqueueMerchants(env, job.userId);
        } else if (job.kind === "merchant") await processMerchants(env, job.userId);
        else await deliverAlert(env, job.userId, job.month);
        message.ack();
      } catch {
        failed = true;
        message.retry();
      }
      await recordBackground(env, job.kind, failed, start).catch(() =>
        console.error("fud_metrics_failed"),
      );
    }
  },
  async scheduled(controller: { scheduledTime: number } | null, env: Env) {
    const start = Date.now();
    const results = await Promise.allSettled([
      resumeGmail(env),
      env.FUD_AGENT_OWNER_ID ? enqueueMerchants(env, env.FUD_AGENT_OWNER_ID) : undefined,
      resumeAlerts(env),
      controller &&
      (env.APP_ORIGIN === stagingOrigin || new Date(controller.scheduledTime).getUTCMinutes() === 0)
        ? Promise.all([pruneOperations(env), checkHome(env.DB, controller.scheduledTime)])
        : undefined,
    ]);
    await recordBackground(
      env,
      "maintenance",
      results.some((result) => result.status === "rejected"),
      start,
    ).catch(() => console.error("fud_metrics_failed"));
  },
};

// Staging has no Cron slot. Recover stuck imports and prune metrics on an authenticated open.
async function maintainStaging(env: Env) {
  const now = Date.now();
  const due = await env.DB.prepare("SELECT 1 FROM ownerHomeState WHERE userId=? AND checkedAt<?")
    .bind(env.FUD_STAGING_OWNER_ID, now - 55 * 60_000)
    .first();
  if (due) await worker.scheduled({ scheduledTime: now }, env);
}

export default worker;
