import { spendingPolicy } from "../../../domain/spendingPolicy";
import { z } from "zod";
import { askModes } from "../../../domain/ask";
import { groups } from "../../../domain/groups";
import { allSourceIds, type GmailStatus } from "../../../domain/gmail";
import type { HomeRecord, PayeeData, RecordData } from "../record-types";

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
  bankTransfer: z.literal(true).optional(),
  incoming: z.literal(true).optional(),
  trip: z.object({ kind: z.enum(["ride", "tip"]), from: z.string(), to: z.string() }).optional(),
});

// Object schemas strip unrecognized fields before serializing Worker data into HTML.
export const recordSchema: z.ZodType<RecordData> = z.object({
  preferences: z.object({
    groups: z.array(group),
    onboarded: z.boolean(),
  }),
  data: z.object({
    spentMinor: number,
    usualSpentMinor: number.nullable().optional(),
    rules: spendingPolicy.optional(),
    spentPace: z.object({ amounts: z.array(number), usual: z.array(number).nullable() }).optional(),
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
  failedToday: z.int().nonnegative().optional(),
  unreadReceipts: z.number().int().nonnegative().optional(),
  latestEmailAt: number.nullable(),
  publicKey: z.string().nullable(),
  merchantAvailable: z.boolean().optional(),
  agentAvailable: z.boolean().optional(),
  askMode: z.enum(askModes).optional(),
});

export const homeSchema: z.ZodType<HomeRecord> = z.object({
  revision: z.string().min(1),
  today: z.iso.date(),
  preferences: z.object({ onboarded: z.boolean() }),
  publicKey: z.string().nullable(),
  merchantAvailable: z.boolean().optional(),
  agentAvailable: z.boolean(),
  askMode: z.enum(askModes).optional(),
  failedToday: z.int().nonnegative(),
  data: z.object({
    spentMinor: number,
    usualSpentMinor: number.nullable(),
    rules: spendingPolicy,
    transactions: z.array(transaction).max(12),
    days: z
      .array(z.object({ date: z.iso.date(), spentMinor: number, count: z.int().positive() }))
      .max(3),
    transfer: z.object({ counterparty: z.string(), amountMinor: number }).nullable(),
  }),
});
export const gmailSchema: z.ZodType<GmailStatus> = z.object({
  configured: z.boolean(),
  connection: z
    .object({
      receiptAi: z
        .object({ revision: z.string().uuid(), enabled: z.boolean(), available: z.boolean() })
        .optional(),
      emailAddress: z.string(),
      sources: z.array(z.enum(allSourceIds)),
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
  automaticGroup: group.optional(),
  transactions: z.array(
    transaction.extend({
      emailId: z.string().nullable(),
      sourceId: z.string().optional(),
      parserId: z.string(),
      reference: z.string().optional(),
    }),
  ),
});
