import webpush from "web-push";
import { alertPayload } from "../domain/alertRules";
import { jakartaDate } from "../domain/spendingRules";
import type { Env } from "./env";
import { Ledger, type PushSubscription } from "./ledger";

function vapidDetails(env: Env) {
  const {
    VAPID_PUBLIC_KEY: publicKey,
    VAPID_PRIVATE_KEY: privateKey,
    VAPID_SUBJECT: subject,
  } = env;
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
}

export async function maybeAlert(env: Env, userId: string): Promise<void> {
  if (vapidDetails(env) === null) return;
  const now = Date.now();
  const today = jakartaDate(now);
  const month = today.slice(0, 7);
  const [existing, subscription] = await Promise.all([
    env.DB.prepare("SELECT month FROM monthAlerts WHERE userId = ? AND month = ?")
      .bind(userId, month)
      .first(),
    env.DB.prepare("SELECT endpoint FROM pushSubscriptions WHERE userId = ? LIMIT 1")
      .bind(userId)
      .first(),
  ]);
  if (existing !== null || subscription === null) return;
  const alert = await new Ledger(env.DB, userId).alert(now);
  if (alert === null) return;
  const payload = JSON.stringify(alertPayload(alert));
  const marker = await env.DB.prepare(
    "INSERT INTO monthAlerts (userId, month, sentAt, payload) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM pushSubscriptions WHERE userId = ?) ON CONFLICT (userId, month) DO NOTHING RETURNING month",
  )
    .bind(userId, month, now, payload, userId)
    .first();
  if (marker !== null) await env.JOBS.send({ kind: "alert", userId, month });
}

export async function deliverAlert(env: Env, userId: string, month: string): Promise<void> {
  const vapid = vapidDetails(env);
  if (vapid === null) return;
  const [outbox, subscriptions] = await Promise.all([
    env.DB.prepare(
      "SELECT payload FROM monthAlerts WHERE userId = ? AND month = ? AND payload IS NOT NULL",
    )
      .bind(userId, month)
      .first<{ payload: string }>(),
    env.DB.prepare("SELECT endpoint, p256dh, auth FROM pushSubscriptions WHERE userId = ?")
      .bind(userId)
      .all<PushSubscription>(),
  ]);
  if (outbox === null || subscriptions.results.length === 0) return;
  // Clear before sending: a concurrent queue delivery cannot reuse the same monthly payload.
  const claimed = await env.DB.prepare(
    "UPDATE monthAlerts SET payload = NULL WHERE userId = ? AND month = ? AND payload = ? RETURNING month",
  )
    .bind(userId, month, outbox.payload)
    .first();
  if (claimed === null) return;
  await Promise.all(
    subscriptions.results.map(async ({ endpoint, p256dh, auth }) => {
      try {
        // The endpoint may have changed Owners after the delivery loaded its subscriptions.
        const current = await env.DB.prepare(
          "SELECT 1 FROM pushSubscriptions WHERE userId = ? AND endpoint = ? AND p256dh = ? AND auth = ?",
        )
          .bind(userId, endpoint, p256dh, auth)
          .first();
        if (current === null) return;
        const request = webpush.generateRequestDetails(
          { endpoint, keys: { p256dh, auth } },
          outbox.payload,
          { vapidDetails: vapid },
        );
        const response = await fetch(request.endpoint, {
          method: request.method,
          headers: request.headers,
          body: request.body === null ? undefined : new Uint8Array(request.body),
        });
        if (response.status === 404 || response.status === 410) {
          await new Ledger(env.DB, userId).unsubscribe(endpoint);
        }
      } catch {
        // A claimed Alert stays claimed when a push service fails; the next receipt cannot resend it.
        console.error("Alert delivery failed");
      }
    }),
  );
}

export async function resumeAlerts(env: Env): Promise<void> {
  // Cron discovers durable work across users; each delivery uses its own scoped claim.
  const { results } = await env.DB.prepare(
    "SELECT userId, month FROM monthAlerts WHERE payload IS NOT NULL",
  ).all<{ userId: string; month: string }>();
  for (const { userId, month } of results) await env.JOBS.send({ kind: "alert", userId, month });
}
