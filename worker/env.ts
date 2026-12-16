import type { ExportPeriod } from "../domain/export";
import type { Ai, D1Database, Queue, R2Bucket } from "@cloudflare/workers-types";

export type Job =
  | { kind: "gmail"; userId: string; connectionId: string }
  | { kind: "alert"; userId: string; month: string }
  | { kind: "report"; userId: string; period: ExportPeriod; through: string };

export type Env = {
  DB: D1Database;
  JOBS: Queue<Job>;
  AI?: Ai;
  MEDIA?: R2Bucket;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  WORKOS_CLIENT_ID: string;
  WORKOS_ISSUER: string;
  APP_ORIGIN: string;
  WORKOS_AUTHKIT_ORIGIN?: string;
  MCP_RESOURCE_URL?: string;
  FUD_STAGING_OWNER_ID?: string;
  GMAIL_CLIENT_ID?: string;
  GMAIL_CLIENT_SECRET?: string;
  GMAIL_REDIRECT_URI?: string;
  TOKEN_ENCRYPTION_KEY?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  NOURIDE_WEBHOOK_URL?: string;
  NOURIDE_WEBHOOK_SECRET?: string;
};
