import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, query, type MutationCtx } from "./_generated/server";
import { emailPayload } from "./emailPayload";
import type { EmailPayload } from "./emailPayload";
import { slimHtml } from "./emailBody";
import { parseEmail } from "./parsers";
import { isOwner } from "./owner";
import { evaluateAlert } from "./alertRules";
import { loadMonth } from "./monthData";
import { jakartaDate } from "./spendingRules";

async function applyParse(ctx: MutationCtx, emailId: Id<"inboundEmails">, email: EmailPayload) {
  const body = await ctx.db
    .query("emailBodies")
    .withIndex("by_emailId", (q) => q.eq("emailId", emailId))
    .unique();
  const parsed = parseEmail({ ...email, text: body?.text, html: body?.html });
  if (parsed.status === "parsed") {
    const reference = parsed.transaction.reference;
    const existing =
      reference === undefined
        ? null
        : await ctx.db
            .query("transactions")
            .withIndex("by_reference", (q) => q.eq("reference", reference))
            .unique();
    const transactionId =
      existing?._id ??
      (await ctx.db.insert("transactions", {
        ...parsed.transaction,
        emailId,
        parserId: parsed.parserId,
      }));
    await ctx.db.patch(emailId, { parse: { status: "parsed", transactionId } });
    return existing === null;
  } else if (parsed.status === "grabReceipt") {
    const existing = await ctx.db.get(emailId);
    const grabReceiptId =
      existing?.parse.status === "grabReceipt"
        ? existing.parse.grabReceiptId
        : await ctx.db.insert("grabReceipts", { ...parsed.grabReceipt, emailId });
    await ctx.db.patch(emailId, { parse: { status: "grabReceipt", grabReceiptId } });
  } else {
    await ctx.db.patch(emailId, { parse: parsed });
  }
  return false;
}

async function alertCurrentMonth(ctx: MutationCtx) {
  const now = Date.now();
  const month = jakartaDate(now).slice(0, 7);
  const existing = await ctx.db
    .query("monthAlerts")
    .withIndex("by_month", (q) => q.eq("month", month))
    .unique();
  if (existing) return;
  // Without keys or a device the send cannot land, so keep the month open for a later email.
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = process.env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !VAPID_SUBJECT) return;
  if ((await ctx.db.query("pushSubscriptions").first()) === null) return;
  const { transactions, payees } = await loadMonth(ctx, month);
  const alert = evaluateAlert(transactions, payees, now);
  if (alert === null) return;
  // The marker and scheduled action commit together; a Gmail retry cannot send twice.
  await ctx.db.insert("monthAlerts", { month, sentAt: now });
  await ctx.scheduler.runAfter(0, internal.push.send, { alert });
}

export const receive = internalMutation({
  args: { email: emailPayload },
  handler: async (ctx, { email }) => {
    const existing = await ctx.db
      .query("inboundEmails")
      .withIndex("by_gmailMessageId", (q) => q.eq("gmailMessageId", email.gmailMessageId))
      .unique();
    if (existing) return null;

    const { text, html, ...row } = email;
    const emailId = await ctx.db.insert("inboundEmails", {
      ...row,
      parse: { status: "unrecognized" },
    });
    await ctx.db.insert("emailBodies", {
      emailId,
      text,
      html: html === undefined ? undefined : slimHtml(html),
    });
    if (await applyParse(ctx, emailId, row)) await alertCurrentMonth(ctx);
    return null;
  },
});

export const reparse = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, { cursor }): Promise<null> => {
    const page = await ctx.db
      .query("inboundEmails")
      .withIndex("by_receivedAt")
      .paginate({ cursor: cursor ?? null, numItems: 25 });
    for (const email of page.page) {
      if (email.parse.status !== "parsed" && email.parse.status !== "grabReceipt") {
        await applyParse(ctx, email._id, email);
      }
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.inboundEmails.reparse, {
        cursor: page.continueCursor,
      });
    }
    return null;
  },
});

export const recent = query({
  args: {},
  handler: async (ctx) => {
    if (!(await isOwner(ctx))) return [];
    return await ctx.db.query("inboundEmails").withIndex("by_receivedAt").order("desc").take(50);
  },
});

export const latestReceivedAt = query({
  args: {},
  handler: async (ctx) => {
    if (!(await isOwner(ctx))) return null;
    const email = await ctx.db
      .query("inboundEmails")
      .withIndex("by_receivedAt")
      .order("desc")
      .first();
    return email?.receivedAt ?? null;
  },
});
