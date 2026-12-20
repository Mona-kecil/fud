import * as Sentry from "@sentry/cloudflare";
import { analyticsId } from "../domain/analytics";
import { sentryPrivacy } from "../domain/sentry";
import type { Env } from "./env";
import { HttpError } from "./errors";
import { GoogleError } from "./google";

export function sentryOptions(env: Env) {
  // Without a DSN the SDK sends nothing.
  return { dsn: env.SENTRY_DSN || undefined, ...sentryPrivacy(env.APP_ORIGIN, env.SENTRY_RELEASE) };
}

// HttpError and a Gmail reconnect are outcomes the Owner sees and acts on, not faults.
export function reportError(error: unknown) {
  if (error instanceof HttpError) return;
  if (error instanceof GoogleError && error.code === "reconnect") return;
  Sentry.captureException(error);
}

// Sentry and PostHog share one pseudonymous id, so an error and a funnel meet on one person.
export async function identify(env: Env, userId: string) {
  if (!env.SENTRY_DSN || !env.ANALYTICS_ID_SECRET) return;
  Sentry.setUser({ id: await analyticsId(env.ANALYTICS_ID_SECRET, userId) });
}

// Parsers throw fixed phrases such as "Missing Total Payment". A runtime error can print
// pieces of the input, so only a plain phrase survives as the reason.
const phrase = /^[A-Za-z][A-Za-z -]{0,79}$/;

export function reportParseFailure(parserId: string, reason: string) {
  const safe = phrase.test(reason) ? reason : "other";
  Sentry.captureMessage("parse_failed", {
    level: "warning",
    tags: { parser: parserId, reason: safe },
    fingerprint: [parserId, safe],
  });
}
