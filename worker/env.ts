import type { Ai, D1Database, Queue, R2Bucket } from "@cloudflare/workers-types";

export type Job =
  | { kind: "gmail"; userId: string; connectionId: string }
  | { kind: "merchant"; userId: string }
  | { kind: "alert"; userId: string; month: string };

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
  SUMOPOD_API_KEY?: string;
  SUMOPOD_MODEL?: string;
  FUD_STAGING_OWNER_ID?: string;
  FUD_PAID_OWNER_IDS?: string;
  FUD_AGENT_OWNER_ID?: string;
  FUD_MERCHANT_AI?: string;
  FUD_AI_CATEGORY_DAILY?: string;
  FUD_AI_CATEGORY_MONTHLY?: string;
  FUD_AI_DAILY_CALLS?: string;
  FUD_AI_MONTHLY_CALLS?: string;
  FUD_AI_RECEIPT_DAILY?: string;
  FUD_AI_RECEIPT_MONTHLY?: string;
  FUD_OPERATOR_IDS?: string;
  FUD_SAMPLE_EVERY?: string;
  FUD_RECEIPT_AI?: string;
  GMAIL_CLIENT_ID?: string;
  GMAIL_CLIENT_SECRET?: string;
  GMAIL_REDIRECT_URI?: string;
  TOKEN_ENCRYPTION_KEY?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
};
