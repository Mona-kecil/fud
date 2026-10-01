import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  inboundEmails: defineTable({
    gmailMessageId: v.string(),
    from: v.string(),
    subject: v.string(),
    receivedAt: v.number(),
    // Legacy bodies; remove these fields after moveBodies finishes.
    text: v.optional(v.string()),
    html: v.optional(v.string()),
    parse: v.union(
      v.object({ status: v.literal("parsed"), transactionId: v.id("transactions") }),
      v.object({ status: v.literal("unrecognized") }),
      v.object({ status: v.literal("failed"), reason: v.string() }),
    ),
  })
    .index("by_gmailMessageId", ["gmailMessageId"])
    .index("by_receivedAt", ["receivedAt"]),
  emailBodies: defineTable({
    emailId: v.id("inboundEmails"),
    text: v.optional(v.string()),
    html: v.optional(v.string()),
  }).index("by_emailId", ["emailId"]),
  transactions: defineTable({
    emailId: v.id("inboundEmails"),
    amountMinor: v.number(),
    currency: v.string(),
    direction: v.union(v.literal("debit"), v.literal("credit")),
    counterparty: v.string(),
    occurredAt: v.number(),
    parserId: v.string(),
  }).index("by_occurredAt", ["occurredAt"]),
});
