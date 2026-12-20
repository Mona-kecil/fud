import type { ExhaustiveDataCollection } from "@sentry/cloudflare";
import { scrubEvent } from "./scrub";
import { stagingOrigin } from "./staging";

export function sentryEnvironment(origin: string): "production" | "staging" | "development" {
  const { protocol, hostname } = new URL(origin);
  if (origin === stagingOrigin || hostname.endsWith(".workers.dev")) return "staging";
  if (protocol === "http:" || hostname === "localhost" || hostname === "127.0.0.1")
    return "development";
  return "production";
}

// Sentry 11 replaced `sendDefaultPii` with `dataCollection`. `satisfies` makes a new SDK
// category fail the build, so each one gets a decision before it collects anything.
const dataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
} satisfies ExhaustiveDataCollection;

// Shared by the API Worker, the web Worker and the browser. Breadcrumbs and tracing stay
// off: a click breadcrumb carries button text, and a span carries URLs. The release is the
// deployed commit, so each error names the exact code that raised it.
export function sentryPrivacy(origin: string, release?: string) {
  return {
    environment: sentryEnvironment(origin),
    ...(release ? { release } : {}),
    dataCollection,
    maxBreadcrumbs: 0,
    beforeBreadcrumb: () => null,
    beforeSend: scrubEvent,
    beforeSendTransaction: () => null,
  };
}
