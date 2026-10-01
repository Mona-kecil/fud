import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, query, type MutationCtx } from "./_generated/server";
import { emailPayload } from "./emailPayload";
import type { EmailPayload } from "./emailPayload";
import { parseEmail } from "./parsers";
import { isOwner } from "./owner";

async function applyParse(ctx: MutationCtx, emailId: Id<"inboundEmails">, email: EmailPayload) {
  const parsed = parseEmail(email);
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

    const emailId = await ctx.db.insert("inboundEmails", {
      ...email,
      parse: { status: "unrecognized" },
    });
    await applyParse(ctx, emailId, email);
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

export const recent = query({
  args: {},
  handler: async (ctx) => {
    if (!(await isOwner(ctx))) return [];
    return ctx.db.query("inboundEmails").withIndex("by_receivedAt").order("desc").take(50);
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
