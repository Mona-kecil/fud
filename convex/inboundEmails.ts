import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, query, type MutationCtx } from "./_generated/server";
import { emailPayload } from "./emailPayload";
import type { EmailPayload } from "./emailPayload";
import { slimHtml } from "./emailBody";
import { parseEmail } from "./parsers";
import { isOwner } from "./owner";

async function applyParse(ctx: MutationCtx, emailId: Id<"inboundEmails">, email: EmailPayload) {
  const body = await ctx.db
    .query("emailBodies")
    .withIndex("by_emailId", (q) => q.eq("emailId", emailId))
    .unique();
  const parsed = parseEmail({ ...email, text: body?.text, html: body?.html });
  if (parsed.status === "parsed") {
    const transactionId = await ctx.db.insert("transactions", {
      ...parsed.transaction,
      emailId,
      parserId: parsed.parserId,
    });
    await ctx.db.patch(emailId, { parse: { status: "parsed", transactionId } });
  } else {
    await ctx.db.patch(emailId, { parse: parsed });
  }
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
    await applyParse(ctx, emailId, row);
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
      if (email.parse.status !== "parsed") await applyParse(ctx, email._id, email);
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.inboundEmails.reparse, {
        cursor: page.continueCursor,
      });
    }
    return null;
  },
});

export const moveBodies = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, { cursor }): Promise<null> => {
    const page = await ctx.db
      .query("inboundEmails")
      .withIndex("by_receivedAt")
      .paginate({ cursor: cursor ?? null, numItems: 25 });
    for (const email of page.page) {
      if (email.text === undefined && email.html === undefined) continue;
      const existing = await ctx.db
        .query("emailBodies")
        .withIndex("by_emailId", (q) => q.eq("emailId", email._id))
        .unique();
      if (!existing) {
        await ctx.db.insert("emailBodies", {
          emailId: email._id,
          text: email.text,
          html: email.html === undefined ? undefined : slimHtml(email.html),
        });
      }
      await ctx.db.patch(email._id, { text: undefined, html: undefined });
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.inboundEmails.moveBodies, {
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
    const emails = await ctx.db
      .query("inboundEmails")
      .withIndex("by_receivedAt")
      .order("desc")
      .take(50);
    return emails.map(({ text: _text, html: _html, ...row }) => row);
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
