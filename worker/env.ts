import type { D1Database, Fetcher, Queue, R2Bucket } from "@cloudflare/workers-types";

export type Job =
  | { kind: "gmail"; userId: string; connectionId: string }
  | { kind: "alert"; userId: string; month: string };

export type Env = {
  DB: D1Database;
  JOBS: Queue<Job>;
  REPORTS?: R2Bucket;
  REPORT_LINK_SECRET?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  GEMINI_DECISION_MODEL?: string;
  GEMINI_EGRESS?: Fetcher;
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
  SENTRY_DSN?: string;
  SENTRY_RELEASE?: string;
  POSTHOG_KEY?: string;
  POSTHOG_HOST?: string;
  ANALYTICS_ID_SECRET?: string;
};
