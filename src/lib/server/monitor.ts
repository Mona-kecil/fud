import * as env from "$app/env/private";
import { captureException } from "@sentry/cloudflare";
import { wrapRequestHandler } from "@sentry/cloudflare/request";
import type { RequestEvent } from "@sveltejs/kit";
import type { Handle } from "@sveltejs/kit/hooks";
import { analyticsId } from "../../../domain/analytics";
import { sentryPrivacy } from "../../../domain/sentry";

// Runs each request inside a Sentry scope. Without a DSN or a Cloudflare context it only
// calls through, so local runs and tests stay silent.
export function monitored(next: Handle): Handle {
  return (input) => {
    const { event } = input;
    const context = event.platform?.ctx;
    if (!env.SENTRY_DSN || !context) return next(input);
    return wrapRequestHandler(
      {
        options: { dsn: env.SENTRY_DSN, ...sentryPrivacy(event.url.origin, import.meta.env.FUD_RELEASE) },
        request: event.request as Parameters<typeof wrapRequestHandler>[0]["request"],
        context,
      },
      () => next(input),
    );
  };
}

export async function reportServerError(error: unknown, event: Pick<RequestEvent, "locals">) {
  if (!env.SENTRY_DSN) return;
  const userId = event.locals.auth?.user?.id;
  captureException(
    error,
    userId && env.ANALYTICS_ID_SECRET
      ? { user: { id: await analyticsId(env.ANALYTICS_ID_SECRET, userId) } }
      : undefined,
  );
}

// The browser tags its error reports with the same pseudonymous id as the Workers.
export function monitorId(userId: string): Promise<string> | null {
  return env.SENTRY_DSN && env.ANALYTICS_ID_SECRET
    ? analyticsId(env.ANALYTICS_ID_SECRET, userId)
    : null;
}
