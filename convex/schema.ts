import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { groupValidator } from "./groups";

export default defineSchema({
  monthAlerts: defineTable({ month: v.string(), sentAt: v.number() }).index("by_month", ["month"]),
  pushSubscriptions: defineTable({
    endpoint: v.string(),
    p256dh: v.string(),
    auth: v.string(),
  }).index("by_endpoint", ["endpoint"]),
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
      v.object({ status: v.literal("grabReceipt"), grabReceiptId: v.id("grabReceipts") }),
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
  grabReceipts: defineTable({
    emailId: v.id("inboundEmails"),
    bookingCode: v.string(),
    kind: v.union(v.literal("ride"), v.literal("tip")),
    amountMinor: v.number(),
    currency: v.string(),
    from: v.string(),
    to: v.string(),
  }).index("by_bookingCode", ["bookingCode"]),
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
