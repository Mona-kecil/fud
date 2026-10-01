import { internalMutation, query } from "./_generated/server";
import { emailPayload } from "./emailPayload";
import { parseEmail } from "./parsers";
import { isOwner } from "./owner";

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
