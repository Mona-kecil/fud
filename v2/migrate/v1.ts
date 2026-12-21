import { Schema } from "effect";
import { grabTrip } from "../../domain/grab";
import type { CategoryRow } from "../../worker/category-book";
import { MigrationError } from "./errors.ts";

// The rows V1 holds, as V1's migrations define them. Decoding refuses a column or JSON field
// this file does not name, so a V1 value cannot vanish on the way to V2.

const { Int, NullOr, String: Text, Struct, Literals } = Schema;
const Flag = Literals([0, 1]);
const Sense = Literals(["debit", "credit"]);
const json = Schema.fromJsonString;

const Parse = Schema.Union([
  Struct({ status: Schema.Literal("parsed"), transactionId: Text }),
  Struct({ status: Schema.Literal("grabReceipt"), grabReceiptId: Text }),
  Struct({ status: Schema.Literal("unrecognized") }),
  Struct({ status: Schema.Literal("failed"), reason: Text }),
]);

/** V1's `storedDraftPayload`. Drafts saved before `occurredTime` lack it. */
const Draft = Struct({
  amountMinor: Int,
  currency: Text,
  direction: Sense,
  counterparty: Text,
  occurredDate: Text,
  occurredTime: Schema.optionalKey(NullOr(Text)),
  occurredAt: Int,
  suggestedGroupId: NullOr(Text),
  suggestionSource: NullOr(Literals(["deterministic", "clef", "gemini", "owner"])),
  paymentMethod: NullOr(Text),
  notes: NullOr(Text),
  confidence: NullOr(Schema.Number),
  reference: NullOr(Text),
});

const GroupChange = Struct({ payeeKey: Text, from: NullOr(Text), to: NullOr(Text) });

const Rules = Struct({
  usualPercent: Int,
  usualIdr: Int,
  abovePercent: Int,
  aboveIdr: Int,
  alertPercent: Int,
  alertIdr: Int,
});

export const rowSchemas = {
  transactions: Struct({
    userId: Text,
    _id: Text,
    _creationTime: Schema.Number,
    emailId: NullOr(Text),
    sourceId: NullOr(Text),
    amountMinor: Int,
    currency: Text,
    direction: Sense,
    counterparty: Text,
    payeeKey: Text,
    occurredAt: Int,
    parserId: Text,
    reference: NullOr(Text),
    bankTransfer: Flag,
    receivedMoney: Flag,
    incoming: Flag,
    deletedAt: NullOr(Int),
    deletedBy: NullOr(Literals(["owner", "mcp"])),
    deletedConsentId: NullOr(Text),
  }),
  inboundEmails: Struct({
    userId: Text,
    _id: Text,
    _creationTime: Schema.Number,
    gmailMessageId: Text,
    mailbox: Text,
    from: Text,
    subject: Text,
    receivedAt: Int,
    parse: json(Parse),
  }),
  grabReceipts: Struct({
    userId: Text,
    _id: Text,
    emailId: Text,
    bookingCode: Text,
    kind: Literals(["ride", "tip"]),
    amountMinor: Int,
    currency: Text,
    from: Text,
    to: Text,
  }),
  ingestionSources: Struct({
    userId: Text,
    id: Text,
    kind: Literals(["voice", "receipt_image", "import", "manual"]),
    status: Literals(["draft", "committed", "rejected"]),
    consentId: NullOr(Text),
    grantGeneration: NullOr(Int),
    r2Key: NullOr(Text),
    extraction: json(Draft),
    transactionId: NullOr(Text),
    createdAt: Int,
    updatedAt: Int,
    expiresAt: Int,
  }),
  payees: Struct({ userId: Text, name: Text, group: Text, ownerConfirmed: Flag }),
  payeeAiGroups: Struct({
    userId: Text,
    name: Text,
    group: NullOr(Text),
    suggestion: NullOr(Text),
    confidence: NullOr(Schema.Number),
    model: Text,
    createdAt: Int,
  }),
  repeatingPaymentEnds: Struct({ userId: Text, name: Text, currency: Text, lastPaidAt: Int }),
  ownerSpendingRules: Struct({
    userId: Text,
    revision: Int,
    rules: json(Rules),
    consentId: NullOr(Text),
    createdAt: Int,
    action: Literals(["set", "reset", "undo"]),
  }),
  groupChangeBatches: Struct({
    userId: Text,
    id: Text,
    consentId: NullOr(Text),
    grantGeneration: NullOr(Int),
    expectedVersion: Int,
    changes: json(Schema.Array(GroupChange)),
    status: Literals(["pending", "applying", "applied"]),
    createdAt: Int,
    expiresAt: Int,
    appliedVersion: NullOr(Int),
    confirmedBefore: Text,
    confirmedAfter: Text,
  }),
  gmailConnections: Struct({
    userId: Text,
    id: Text,
    emailAddress: Text,
    sources: Text,
    days: Int,
    consentFrom: Int,
    tokens: Schema.optionalKey(Text),
    syncedThrough: Int,
    lastImportedAt: NullOr(Int),
    lastError: NullOr(Text),
    runId: NullOr(Text),
    runFrom: NullOr(Int),
    runThrough: NullOr(Int),
    pageToken: NullOr(Text),
    leaseToken: NullOr(Text),
    leaseUntil: Int,
  }),
  mcpGrants: Struct({
    userId: Text,
    consentId: Text,
    clientId: Text,
    access: Literals(["read", "write", "revoked"]),
    generation: Int,
    createdAt: Int,
    allowRules: Flag,
  }),
  ownerAnalytics: Struct({ userId: Text, enabled: Flag }),
  ownerDailySpending: Struct({
    userId: Text,
    date: Text,
    spentMinor: Int,
    txCount: Int,
    nonIncomingCount: Int,
  }),
};

export type TableName = keyof typeof rowSchemas;
export const tableNames = Object.keys(rowSchemas) as TableName[];

export type Rows = {
  [Name in TableName]: ReadonlyArray<(typeof rowSchemas)[Name]["Type"]>;
};
export type Row<Name extends TableName> = Rows[Name][number];
export type RawRow = Readonly<Record<string, unknown>>;
export type RawTables = { [Name in TableName]: ReadonlyArray<RawRow> };

/** What a dump file holds: rows as V1 stored them. */
export type RawDump = {
  readonly format: 1;
  /** When the read began. Drafts that had expired by then stay drafts no longer. */
  readonly asOf: number;
  readonly hasTokens: boolean;
  readonly tables: RawTables;
};

export type V1Dump = Omit<RawDump, "tables"> & { readonly tables: Rows };

export const primaryKeys: Record<TableName, ReadonlyArray<string>> = {
  transactions: ["userId", "_id"],
  inboundEmails: ["userId", "_id"],
  grabReceipts: ["userId", "_id"],
  ingestionSources: ["userId", "id"],
  payees: ["userId", "name"],
  payeeAiGroups: ["userId", "name"],
  repeatingPaymentEnds: ["userId", "name", "currency"],
  ownerSpendingRules: ["userId", "revision"],
  groupChangeBatches: ["userId", "id"],
  gmailConnections: ["userId"],
  mcpGrants: ["userId", "consentId"],
  ownerAnalytics: ["userId"],
  ownerDailySpending: ["userId", "date"],
};

/** The rows V1's `categorySql` returns, from the two tables it reads. */
export function categoryRows(
  payees: Rows["payees"],
  guesses: Rows["payeeAiGroups"],
): CategoryRow[] {
  return [
    ...payees.map(({ name, group, ownerConfirmed }) => ({
      name,
      group: group as CategoryRow["group"],
      suggestion: null,
      confirmed: ownerConfirmed,
      guessed: 0,
    })),
    ...guesses
      .filter(({ group, suggestion }) => group !== null || suggestion !== null)
      .map(({ name, group, suggestion }) => ({
        name,
        group: group as CategoryRow["group"],
        suggestion: suggestion as CategoryRow["suggestion"],
        confirmed: 0,
        guessed: 1,
      })),
  ];
}

/** V1's month-row label for a Grab charge. See "Grab Trip label" in CONTEXT.md. */
export function tripLabel(row: Row<"transactions">, receipts: Rows["grabReceipts"]) {
  const trip = grabTrip(row, receipts);
  return trip && `${trip.kind === "tip" ? "Tip · " : ""}${trip.from} → ${trip.to}`;
}

export function emptyTables(): { [Name in TableName]: RawRow[] } {
  return Object.fromEntries(tableNames.map((name) => [name, []])) as unknown as {
    [Name in TableName]: RawRow[];
  };
}

export function decodeDump(input: unknown): V1Dump {
  const raw = input as RawDump;
  if (raw?.format !== 1 || typeof raw.asOf !== "number" || typeof raw.tables !== "object")
    throw new MigrationError("v1.dump.format", "dump");
  const tables: Record<string, unknown[]> = {};
  for (const name of tableNames) {
    const rows = raw.tables[name];
    if (!Array.isArray(rows)) throw new MigrationError("v1.dump.table", name);
    const decode = Schema.decodeUnknownSync(rowSchemas[name], { onExcessProperty: "error" });
    tables[name] = rows.map((row) => {
      try {
        return decode(row);
      } catch (cause) {
        const id = primaryKeys[name].map((column) => String(row[column])).join("/");
        throw new MigrationError(`v1.decode.${name}`, id, String(cause));
      }
    });
  }
  return { format: 1, asOf: raw.asOf, hasTokens: raw.hasTokens === true, tables: tables as unknown as Rows };
}
