import { z } from "zod";
import { groups } from "../../../domain/groups";
import type { GmailStatus } from "../../../domain/gmail";
import type { PayeeData, RecordData } from "../record-types";

const group = z.enum(groups.map(({ id }) => id));
const number = z.number().finite();
const transaction = z.object({
  _id: z.string(),
  _creationTime: number,
  counterparty: z.string(),
  occurredAt: number,
  amountMinor: number,
  currency: z.string(),
  direction: z.enum(["debit", "credit"]),
  group: group.nullable(),
  big: z.boolean(),
  trip: z.object({ kind: z.enum(["ride", "tip"]), from: z.string(), to: z.string() }).optional(),
});

// Object schemas strip unrecognized fields before serializing Worker data into HTML.
export const recordSchema: z.ZodType<RecordData> = z.object({
  preferences: z.object({
    bigThresholdMinor: number,
    groups: z.array(group),
    onboarded: z.boolean(),
  }),
  data: z.object({
    spentMinor: number,
    everydayMinor: number,
    bigMinor: number,
    normalMinor: number.nullable(),
    pace: z.object({ everydayMinor: z.array(number), normalMinor: z.array(number).nullable() }),
    repeating: z.array(
      z.object({
        name: z.string(),
        counterparty: z.string(),
        group: group.nullable(),
        currency: z.string(),
        amountMinor: number,
        lastPaidAt: number,
        nextDate: z.string(),
      }),
    ),
    groups: z.array(z.object({ group: group.nullable(), amountMinor: number, count: number })),
    transactions: z.array(transaction),
    ungroupedPayees: number,
    earliestMonth: z.string().nullable(),
    suggestions: z.array(z.object({ name: z.string(), group })),
    against: z.array(
      z.object({ group: group.nullable(), amountMinor: number, usualMinor: number.nullable() }),
    ),
  }),
  trends: z.object({
    today: z.string(),
    months: z.array(
      z.object({
        month: z.string(),
        spentMinor: number,
        everydayMinor: number,
        bigMinor: number,
        partial: z.boolean(),
      }),
    ),
    groups: z.array(
      z.object({
        group: group.nullable(),
        amountMinor: number,
        usualMinor: number.nullable(),
        months: z.array(number),
      }),
    ),
  }),
  emails: z.array(
    z.object({
      _id: z.string(),
      _creationTime: number,
      gmailMessageId: z.string(),
      from: z.string(),
      subject: z.string(),
      receivedAt: number,
      parse: z.discriminatedUnion("status", [
        z.object({ status: z.literal("parsed"), transactionId: z.string() }),
        z.object({ status: z.literal("grabReceipt"), grabReceiptId: z.string() }),
        z.object({ status: z.literal("unrecognized") }),
        z.object({ status: z.literal("failed"), reason: z.string() }),
      ]),
    }),
  ),
  latestEmailAt: number.nullable(),
  publicKey: z.string().nullable(),
});

export const gmailSchema: z.ZodType<GmailStatus> = z.object({
  configured: z.boolean(),
  connection: z
    .object({
      emailAddress: z.string(),
      sources: z.array(z.enum(["bca", "klikbca", "grab", "apple"])),
      days: z.union([z.literal(30), z.literal(90), z.literal(365)]),
      lastImportedAt: number.nullable(),
      status: z.enum(["idle", "importing", "error"]),
      error: z.string().nullable(),
    })
    .nullable(),
});

export const payeeSchema: z.ZodType<PayeeData> = z.object({
  today: z.string(),
  group: group.nullable(),
  spentMinor: number,
  count: number,
  averageDebitMinor: number.nullable(),
  firstDate: z.string().nullable(),
  latestDate: z.string().nullable(),
  months: z.array(z.object({ month: z.string(), amountMinor: number })),
  name: z.string(),
  counterparty: z.string(),
  suggestedGroup: group.nullable(),
  transactions: z.array(
    transaction.extend({
      emailId: z.string(),
      parserId: z.string(),
      reference: z.string().optional(),
    }),
  ),
});
