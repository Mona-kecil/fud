import { Schema } from "effect";

export const Minor = Schema.Int.pipe(Schema.brand("Minor"));
export type Minor = typeof Minor.Type;

/** Whole milliseconds since 1970. D1 refuses a fraction. */
export const Instant = Schema.Int;

export const Currency = Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/));
export type Currency = typeof Currency.Type;

export const Money = Schema.Struct({ amount: Minor, currency: Currency });
export type Money = typeof Money.Type;

export const Direction = Schema.Literals(["out", "in"]);
export type Direction = typeof Direction.Type;

export const CategoryKind = Schema.Literals(["spending", "income", "internal"]);
export type CategoryKind = typeof CategoryKind.Type;

export const TaxKind = Schema.NonEmptyString.pipe(Schema.brand("TaxKind"));
export type TaxKind = typeof TaxKind.Type;

const isRealDate = (year: number, month: number, day: number) => {
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
};

export const LocalDate = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/),
  Schema.makeFilter((value: string) =>
    isRealDate(Number(value.slice(0, 4)), Number(value.slice(5, 7)), Number(value.slice(8, 10))),
  ),
).pipe(Schema.brand("LocalDate"));
export type LocalDate = typeof LocalDate.Type;

export const Month = Schema.String.check(Schema.isPattern(/^\d{4}-(0[1-9]|1[0-2])$/)).pipe(
  Schema.brand("Month"),
);
export type Month = typeof Month.Type;

export const TimeZone = Schema.Literals(["WIB", "WITA", "WIT"]);
export type TimeZone = typeof TimeZone.Type;

export const timeZones = {
  WIB: "Asia/Jakarta",
  WITA: "Asia/Makassar",
  WIT: "Asia/Jayapura",
} as const;

export const Category = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  kind: CategoryKind,
  taxKind: Schema.NullOr(TaxKind),
  inRepeatingPayments: Schema.Boolean,
  archivedAt: Schema.NullOr(Instant),
});
export type Category = typeof Category.Type;

export const Account = Schema.Struct({
  id: Schema.String,
  institutionText: Schema.String,
  last4: Schema.NullOr(Schema.String),
  label: Schema.String,
  archivedAt: Schema.NullOr(Instant),
});
export type Account = typeof Account.Type;

export const Actor = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("owner") }),
  Schema.Struct({ kind: Schema.Literal("agent"), consentId: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("system"), job: Schema.String }),
]);
export type Actor = typeof Actor.Type;

export const Source = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("gmail"),
    mailbox: Schema.String,
    messageId: Schema.String,
    from: Schema.String,
    subject: Schema.String,
    receivedAt: Instant,
  }),
  Schema.Struct({
    kind: Schema.Literal("upload"),
    media: Schema.Literals(["image", "audio", "pdf"]),
    consentId: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("csv"), consentId: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("manual"), actor: Actor }),
]);
export type Source = typeof Source.Type;

export const PartyRole = Schema.Literals(["payer", "payee", "merchant", "bank", "other"]);
export type PartyRole = typeof PartyRole.Type;

export const Party = Schema.Struct({ text: Schema.String, role: PartyRole });
export type Party = typeof Party.Type;

export const ExtractedItem = Schema.Struct({
  amountText: Schema.String,
  feeText: Schema.NullOr(Schema.String),
  totalText: Schema.NullOr(Schema.String),
  statedIdrText: Schema.NullOr(Schema.String),
  dateText: Schema.NullOr(Schema.String),
  timeText: Schema.NullOr(Schema.String),
  direction: Direction,
  parties: Schema.Array(Party),
  accountText: Schema.NullOr(Schema.String),
  referenceText: Schema.NullOr(Schema.String),
  bankTransfer: Schema.Boolean,
  suggestedCategoryId: Schema.NullOr(Schema.String),
  categorySure: Schema.Boolean,
  itemText: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
});
export type ExtractedItem = typeof ExtractedItem.Type;

export const Extraction = Schema.Struct({
  model: Schema.Union([
    Schema.TemplateLiteral([Schema.Literal("gemini@"), Schema.String]),
    Schema.TemplateLiteral([Schema.Literal("parser:"), Schema.String]),
  ]),
  promptVersion: Schema.String,
  extractedAt: Instant,
  items: Schema.Array(ExtractedItem),
});
export type Extraction = typeof Extraction.Type;

export const SourceRecord = Schema.Struct({
  id: Schema.String,
  source: Source,
  extraction: Schema.NullOr(Extraction),
  createdAt: Instant,
});
export type SourceRecord = typeof SourceRecord.Type;

export const PendingReason = Schema.Literals(["grounding", "draft", "fx", "duplicate"]);
export type PendingReason = typeof PendingReason.Type;

export const Transaction = Schema.Struct({
  id: Schema.String,
  sourceId: Schema.String,
  itemIndex: Schema.Int,
  /** Other sources that describe this same payment. */
  alsoSourceIds: Schema.Array(Schema.String),
  status: Schema.Literals(["posted", "pending"]),
  pendingReason: Schema.NullOr(PendingReason),
  occurredAt: Instant,
  money: Money,
  idr: Schema.NullOr(
    Schema.Struct({
      amount: Minor,
      rate: Schema.String,
      rateDate: LocalDate,
      rateSource: Schema.Literals(["statement", "frankfurter", "owner"]),
    }),
  ),
  direction: Direction,
  payeeKey: Schema.String,
  counterparty: Schema.String,
  accountId: Schema.NullOr(Schema.String),
  categoryOverrideId: Schema.NullOr(Schema.String),
  reference: Schema.NullOr(Schema.String),
  bankTransfer: Schema.Boolean,
  note: Schema.NullOr(Schema.String),
  deletedAt: Schema.NullOr(Instant),
});
export type Transaction = typeof Transaction.Type;

export type EditableTransaction = Omit<Transaction, "id" | "sourceId" | "itemIndex" | "reference">;

export const Payee = Schema.Struct({
  key: Schema.String,
  categoryId: Schema.NullOr(Schema.String),
  suggestedCategoryId: Schema.NullOr(Schema.String),
});
export type Payee = typeof Payee.Type;

// Both go into a Gmail search, so neither may hold anything that changes what it asks.
const hostname =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const searchable = /^(?=.*\S)[^"\\\u201c\u201d\u2028\u2029\p{Cc}]{1,200}$/u;

/** Mail fud may open. */
export const Sender = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("domain"),
    domain: Schema.String.check(Schema.isPattern(hostname)),
  }),
  Schema.Struct({
    kind: Schema.Literal("forwarded"),
    subject: Schema.String.check(Schema.isPattern(searchable)),
  }),
]);
export type Sender = typeof Sender.Type;

export const Settings = Schema.Struct({
  zone: TimeZone,
  transferCheckMinIdr: Minor,
  ownerNames: Schema.Array(Schema.String),
  senders: Schema.Array(Sender).check(Schema.isMaxLength(50)),
});
export type Settings = typeof Settings.Type;

export const Cadence = Schema.Literals(["week", "month", "quarter", "year"]);
export type Cadence = typeof Cadence.Type;

export const SeriesKey = Schema.Struct({
  payeeKey: Schema.String,
  currency: Currency,
  direction: Direction,
  amount: Minor,
});
export type SeriesKey = typeof SeriesKey.Type;

export const Dismissal = Schema.Struct({
  ...SeriesKey.fields,
  endedAt: Schema.NullOr(Instant),
});
export type Dismissal = typeof Dismissal.Type;

export const YearEndBalance = Schema.Struct({
  accountId: Schema.String,
  year: Schema.Int,
  amount: Schema.NullOr(Minor),
});
export type YearEndBalance = typeof YearEndBalance.Type;

export const TaxYear = Schema.Struct({
  year: Schema.Int,
  lockedAt: Schema.NullOr(Instant),
});
export type TaxYear = typeof TaxYear.Type;

export const ChangeId = Schema.Int.pipe(Schema.brand("ChangeId"));
export type ChangeId = typeof ChangeId.Type;

const entryOf = <const Entity extends string, Row extends Schema.Top>(entity: Entity, row: Row) =>
  Schema.Struct({ entity: Schema.Literal(entity), before: Schema.NullOr(row), after: row });

export const ChangeEntry = Schema.Union([
  entryOf("source", SourceRecord),
  entryOf("transaction", Transaction),
  entryOf("category", Category),
  entryOf("account", Account),
  entryOf("payee", Payee),
  entryOf("balance", YearEndBalance),
  entryOf("dismissal", Dismissal),
  entryOf("taxYear", TaxYear),
  entryOf("settings", Settings),
]);
export type ChangeEntry = typeof ChangeEntry.Type;
export type Entity = ChangeEntry["entity"];
export type Row<E extends Entity = Entity> = Extract<ChangeEntry, { entity: E }>["after"];

export const Change = Schema.Struct({
  id: ChangeId,
  actor: Actor,
  at: Instant,
  undoes: Schema.NullOr(ChangeId),
  entries: Schema.Array(ChangeEntry),
});
export type Change = typeof Change.Type;
