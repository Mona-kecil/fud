import * as env from "$app/env/public";
import { captureException, init } from "@sentry/browser";
import type { HandleClientError } from "@sveltejs/kit/hooks";
import { sentryPrivacy } from "../domain/sentry";

// No Session Replay, no tracing: both record what the page shows, which is money.
if (env.PUBLIC_SENTRY_DSN) {
  init({
    dsn: env.PUBLIC_SENTRY_DSN,
    // A same-origin route relays envelopes, so an ad blocker cannot drop them.
    tunnel: "/api/monitoring",
    ...sentryPrivacy(location.origin, import.meta.env.FUD_RELEASE),
  });
}

export const handleError: HandleClientError = ({ kind, error }) => {
  // A link to a server route such as /sign-in raises a framework 404 before the browser loads it.
  if (kind === "unknown" && env.PUBLIC_SENTRY_DSN) captureException(error);
  return { message: "Request could not be completed." };
};
