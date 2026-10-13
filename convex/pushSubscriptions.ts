import { v } from "convex/values";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { isOwner } from "./owner";

export const publicKey = query({
  args: {},
  handler: async (ctx) => {
    if (!(await isOwner(ctx))) return null;
    return process.env.VAPID_PUBLIC_KEY || null;
  },
});

export const subscribe = mutation({
  args: { endpoint: v.string(), p256dh: v.string(), auth: v.string() },
  handler: async (ctx, subscription) => {
    if (!(await isOwner(ctx))) throw new Error("Only the Owner can turn on Alerts.");
    const endpoint = new URL(subscription.endpoint);
    if (endpoint.protocol !== "https:" || !subscription.p256dh || !subscription.auth) {
      throw new Error("Use a valid Web Push subscription.");
    }
    const existing = await ctx.db
      .query("pushSubscriptions")
      .withIndex("by_endpoint", (q) => q.eq("endpoint", subscription.endpoint))
      .unique();
    if (existing) await ctx.db.patch(existing._id, subscription);
    else await ctx.db.insert("pushSubscriptions", subscription);
    return null;
  },
});

export const unsubscribe = mutation({
  args: { endpoint: v.string() },
  handler: async (ctx, { endpoint }) => {
    if (!(await isOwner(ctx))) throw new Error("Only the Owner can turn off Alerts.");
    const existing = await ctx.db
      .query("pushSubscriptions")
      .withIndex("by_endpoint", (q) => q.eq("endpoint", endpoint))
      .unique();
    if (existing) await ctx.db.delete(existing._id);
    return null;
  },
});

export const all = internalQuery({
  args: {},
  handler: (ctx) => ctx.db.query("pushSubscriptions").collect(),
});

export const remove = internalMutation({
  args: { id: v.id("pushSubscriptions") },
  handler: async (ctx, { id }) => {
    if (await ctx.db.get(id)) await ctx.db.delete(id);
    return null;
  },
});
