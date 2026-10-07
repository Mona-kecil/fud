import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { groupValidator } from "./groups";

export default defineSchema({
  payees: defineTable({ name: v.string(), group: groupValidator }).index("by_name", ["name"]),
  repeatingPaymentEnds: defineTable({
    name: v.string(),
    currency: v.string(),
    lastPaidAt: v.number(),
  }).index("by_name_currency", ["name", "currency"]),
  inboundEmails: defineTable({
    gmailMessageId: v.string(),
    from: v.string(),
    subject: v.string(),
    receivedAt: v.number(),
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
    reference: v.optional(v.string()),
  })
    .index("by_occurredAt", ["occurredAt"])
    .index("by_reference", ["reference"]),
});
