import { z } from "zod";

// Every property is an enum. A free-form string has no place here, so an amount, a merchant
// name, an email address or any other text cannot reach PostHog.
export const screens = ["home", "trends", "payee", "emails", "settings"] as const;

export type Screen = (typeof screens)[number];

const signedIn = z.strictObject({ name: z.literal("signed_in") });
const screenViewed = z.strictObject({ name: z.literal("screen_viewed"), screen: z.enum(screens) });

// The two events a client reports. Everything else fires where the work happens.
export const clientEvent = z.discriminatedUnion("name", [signedIn, screenViewed]);
export const browserEvent = screenViewed;

type ServerEvent =
  | {
      name: "payment_added";
      source: "voice" | "receipt_image" | "import" | "manual";
      via: "app" | "ai";
    }
  | { name: "gmail_connected" }
  | { name: "gmail_disconnected" }
  | { name: "ai_client_connected"; access: "read" | "write" }
  | { name: "payee_grouped"; by: "owner" | "ai" }
  | { name: "report_exported"; via: "app" | "ai" }
  | { name: "payment_deleted"; by: "owner" | "ai" }
  | { name: "alerts_turned_on" }
  | { name: "alerts_turned_off" };

export type AnalyticsEvent = z.infer<typeof clientEvent> | ServerEvent;

export const defaultPosthogHost = "https://eu.i.posthog.com";

// A keyed hash keeps one person's events together without naming them. PostHog and Sentry
// see this id and never the WorkOS user id.
export async function analyticsId(secret: string, userId: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(userId));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

export type StampedEvent = { distinctId: string; at: number; event: AnalyticsEvent };

// Capture payload for PostHog's /batch endpoint. It sets no person properties and tells
// PostHog to store no IP address or location.
export function posthogBatch(apiKey: string, events: readonly StampedEvent[]) {
  return {
    api_key: apiKey,
    batch: events.map(({ distinctId, at, event: { name, ...properties } }) => ({
      event: name,
      distinct_id: distinctId,
      timestamp: new Date(at).toISOString(),
      properties: { ...properties, $ip: null, $geoip_disable: true },
    })),
  };
}
