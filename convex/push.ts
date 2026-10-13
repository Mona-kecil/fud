"use node";

import webpush from "web-push";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { alertPayload, alertValidator } from "./alertRules";

export const send = internalAction({
  args: { alert: alertValidator },
  handler: async (ctx, { alert }) => {
    const publicKey = process.env.VAPID_PUBLIC_KEY;
    const privateKey = process.env.VAPID_PRIVATE_KEY;
    const subject = process.env.VAPID_SUBJECT;
    if (!publicKey || !privateKey || !subject) {
      console.warn("Far above Alert skipped: VAPID env is missing.");
      return null;
    }
    webpush.setVapidDetails(subject, publicKey, privateKey);
    const subscriptions = await ctx.runQuery(internal.pushSubscriptions.all, {});
    const payload = JSON.stringify(alertPayload(alert));
    await Promise.all(
      subscriptions.map(async ({ _id, endpoint, p256dh, auth }) => {
        try {
          await webpush.sendNotification({ endpoint, keys: { p256dh, auth } }, payload);
        } catch (error) {
          if (
            typeof error === "object" &&
            error !== null &&
            "statusCode" in error &&
            (error.statusCode === 404 || error.statusCode === 410)
          ) {
            await ctx.runMutation(internal.pushSubscriptions.remove, { id: _id });
          } else {
            console.error("Far above Alert delivery failed", { subscriptionId: _id });
          }
        }
      }),
    );
    return null;
  },
});
