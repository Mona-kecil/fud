import type { R2Bucket } from "@cloudflare/workers-types";
import { z } from "zod";
import {
  formatCsvReport,
  reportFilename,
  reportPeriods,
  type PeriodReport,
  type ReportFormat,
} from "../domain/export";
import { formatXlsxReport } from "../domain/export-xlsx";
import type { Env } from "./env";
import { HttpError } from "./errors";

const DAY_MS = 86_400_000;
const RETENTION_MS = 90 * DAY_MS;
const LINK_TTL_MS = 7 * DAY_MS;
const LIST_PAGES = 10;
const encoder = new TextEncoder();

export type FileFormat = Exclude<ReportFormat, "json">;

const fileFormats: Record<
  FileFormat,
  { contentType: string; render: (report: PeriodReport) => Promise<Uint8Array> | Uint8Array }
> = {
  pdf: {
    contentType: "application/pdf",
    // pdf-lib, fontkit and the fonts add ~60 ms to every cold start; load them only for a PDF.
    render: async (report) => (await import("./export-pdf")).formatPdfReport(report),
  },
  xlsx: {
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    render: formatXlsxReport,
  },
  csv: {
    contentType: "text/csv; charset=utf-8",
    render: (report) => encoder.encode(formatCsvReport(report)),
  },
};

export type ReportFile = {
  format: FileFormat;
  filename: string;
  contentType: string;
  url: string;
  expiresAt: string;
};

/** The AI connection a link was issued to. A change to its access or revocation ends the link. */
export type LinkGrant = { consentId: string; generation: number };

const claims = z.strictObject({
  key: z.string().min(1).max(512),
  userId: z.string().min(1).max(256),
  consentId: z.string().min(1).max(256),
  generation: z.number().int().nonnegative(),
  exp: z.number().int(),
});
type Claims = z.infer<typeof claims>;

const stored = z.object({
  createdAt: z.string(),
  period: z.enum(reportPeriods),
  from: z.string(),
  through: z.string(),
  format: z.enum(["pdf", "xlsx", "csv"]),
});

type Storage = { bucket: R2Bucket; secret: string };

// A short secret makes the signature guessable, so it counts as missing.
function storage(env: Env): Storage | null {
  const secret = env.REPORT_LINK_SECRET;
  return env.REPORTS && secret && secret.length >= 32 ? { bucket: env.REPORTS, secret } : null;
}

function requireStorage(env: Env): Storage {
  const found = storage(env);
  if (!found)
    throw new HttpError(
      503,
      "Report files are not set up on this server. Ask for the json format instead.",
    );
  return found;
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function fromBase64url(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );
}

function hmacKey(secret: string) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signReportLink(secret: string, payload: Claims): Promise<string> {
  const body = base64url(encoder.encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(body));
  return `${body}.${base64url(new Uint8Array(signature))}`;
}

async function verifyReportLink(secret: string, token: string): Promise<Claims | null> {
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra !== undefined) return null;
  try {
    const valid = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(secret),
      fromBase64url(signature),
      encoder.encode(body),
    );
    if (!valid) return null;
    const parsed = claims.safeParse(JSON.parse(new TextDecoder().decode(fromBase64url(body))));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function link(
  env: Env,
  origin: string,
  owner: { userId: string; grant: LinkGrant },
  key: string,
  format: FileFormat,
  now: number,
): Promise<ReportFile> {
  const { secret } = requireStorage(env);
  const exp = now + LINK_TTL_MS;
  const token = await signReportLink(secret, {
    key,
    userId: owner.userId,
    consentId: owner.grant.consentId,
    generation: owner.grant.generation,
    exp,
  });
  return {
    format,
    filename: key.slice(key.lastIndexOf("/") + 1),
    contentType: fileFormats[format].contentType,
    url: new URL(`/reports/${token}`, origin).toString(),
    expiresAt: new Date(exp).toISOString(),
  };
}

export async function storeReport(
  env: Env,
  origin: string,
  owner: { userId: string; grant: LinkGrant },
  report: PeriodReport,
  format: FileFormat,
): Promise<ReportFile> {
  const { bucket } = requireStorage(env);
  const { contentType, render } = fileFormats[format];
  const now = Date.now();
  const filename = reportFilename(report, format);
  const key = `${owner.userId}/${crypto.randomUUID()}/${filename}`;
  await bucket.put(key, await render(report), {
    httpMetadata: { contentType },
    customMetadata: {
      createdAt: new Date(now).toISOString(),
      period: report.period,
      from: report.from,
      through: report.through,
      format,
    },
  });
  return link(env, origin, owner, key, format, now);
}

/** Stored files from the last 90 days, newest first, each with a fresh link. */
export async function listReports(
  env: Env,
  origin: string,
  owner: { userId: string; grant: LinkGrant },
  limit: number,
  now = Date.now(),
) {
  const { bucket } = requireStorage(env);
  const found: { key: string; uploaded: number; meta: z.infer<typeof stored> }[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < LIST_PAGES; page++) {
    const listed = await bucket.list({
      prefix: `${owner.userId}/`,
      include: ["customMetadata"],
      ...(cursor ? { cursor } : {}),
    });
    for (const object of listed.objects) {
      const meta = stored.safeParse(object.customMetadata);
      if (meta.success && now - object.uploaded.getTime() <= RETENTION_MS)
        found.push({ key: object.key, uploaded: object.uploaded.getTime(), meta: meta.data });
    }
    if (!listed.truncated) break;
    cursor = listed.cursor;
  }
  found.sort((a, b) => b.uploaded - a.uploaded);
  return Promise.all(
    found.slice(0, limit).map(async ({ key, meta }) => ({
      period: meta.period,
      from: meta.from,
      through: meta.through,
      createdAt: meta.createdAt,
      file: await link(env, origin, owner, key, meta.format, now),
    })),
  );
}

function missing() {
  return Response.json(
    { error: "Report not found." },
    {
      status: 404,
      headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
    },
  );
}

/** GET /reports/<token>. The signed token is the credential, so every failure answers the same 404. */
export async function downloadReport(request: Request, env: Env, now = Date.now()) {
  try {
    return await serve(request, env, now);
  } catch {
    // The path holds the credential. Log a fixed message only.
    console.error("fud_report_download_failed");
    return Response.json(
      { error: "Your request could not be completed. Try again." },
      {
        status: 503,
        headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
      },
    );
  }
}

async function serve(request: Request, env: Env, now: number) {
  const token = /^\/reports\/([\w-]+\.[\w-]+)$/.exec(new URL(request.url).pathname)?.[1];
  const found = storage(env);
  if (request.method !== "GET" || !token || !found) return missing();
  const link = await verifyReportLink(found.secret, token);
  if (!link || link.exp <= now || !link.key.startsWith(`${link.userId}/`)) return missing();
  const grant = await env.DB.prepare(
    "SELECT access, generation FROM mcpGrants WHERE userId = ? AND consentId = ?",
  )
    .bind(link.userId, link.consentId)
    .first<{ access: string; generation: number }>();
  if (
    !grant ||
    grant.generation !== link.generation ||
    (grant.access !== "read" && grant.access !== "write")
  )
    return missing();
  const object = await found.bucket.get(link.key);
  if (!object || now - object.uploaded.getTime() > RETENTION_MS) return missing();
  const filename = link.key.slice(link.key.lastIndexOf("/") + 1).replace(/[^\w.-]/g, "_");
  return new Response(object.body as unknown as BodyInit, {
    headers: {
      "Content-Type": object.httpMetadata?.contentType ?? "application/octet-stream",
      "Content-Length": String(object.size),
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
