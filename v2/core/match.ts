// Whether two sources describe one payment. The rules are the table in
// docs/v2-architecture.md, "Same payment, two sources": a link needs proof, and anything
// less asks the Owner.
import { daysBetween, localDate, taxYear, writtenPrecision } from "./calendar.ts";
import type { Edit } from "./commit.ts";
import { commonWords } from "./common-words.ts";
import { impliedRate } from "./convert.ts";
import type {
  Direction,
  ExtractedItem,
  LocalDate,
  Minor,
  Money,
  Sender,
  Source,
  SourceRecord,
  TimeZone,
  Transaction,
} from "./model.ts";
import { parseMoney } from "./money.ts";
import { normalizeName, type ResolvedItem } from "./resolve.ts";

const hourMs = 3_600_000;
const dayMs = 24 * hourMs;
export const matchDays = 3;
const daysMs = matchDays * dayMs;
/** Rp 10.000, in sen: the most a bank folds into one figure as its fee. */
const foldedFee = 1_000_000;

/** What one source says about a payment. */
export type Report = {
  /** The domain that let the mail in, or a forwarded mail's subject. Null for what is not mail. */
  readonly sender: string | null;
  readonly reference: string | null;
  /** Every field the model copied but the name and note, as one string. Null with no extraction. */
  readonly copy: string | null;
  /** The item's name and note, whatever their case and spacing. Null with no extraction. */
  readonly wording: string | null;
  /** Every figure the message prints: amount, total, amount plus fee and stated rupiah. */
  readonly figures: ReadonlyArray<Money>;
  /** The rupiah the source says a foreign charge took. */
  readonly statedIdr: Minor | null;
};

/** A new item, as the matcher sees it. */
export type Sighting = Report & {
  readonly copy: string;
  readonly wording: string;
  readonly direction: Direction;
  readonly money: Money;
  readonly occurredAt: number;
  readonly counterparty: string;
  /** The message writes a date and a time with seconds, which a proof by copy needs. */
  readonly toTheSecond: boolean;
  /** The message writes a day and no time, so `occurredAt` is a stand-in. */
  readonly dayOnly: boolean;
};

export type Candidate = {
  readonly row: Transaction;
  readonly reports: ReadonlyArray<Report>;
  /** The mail that made the row writes a day and no time. */
  readonly dayOnly: boolean;
  /** The mail that made the row holds no other item. */
  readonly onlyItem: boolean;
};

export type Match =
  | { readonly kind: "link"; readonly row: Transaction }
  | { readonly kind: "duplicate"; readonly rows: ReadonlyArray<Transaction> }
  | { readonly kind: "new" };

export const referenceOf = (text: string | null): string | null => text?.trim() || null;

export function senderOf(source: Source, senders: ReadonlyArray<Sender>): string | null {
  if (source.kind !== "gmail") return null;
  const address = (/<([^<>]*)>\s*$/.exec(source.from)?.[1] ?? source.from).trim().toLowerCase();
  // All forwarded mail comes from the Owner, so only its subject tells the senders apart.
  const forwarded = `forwarded:${source.subject}`;
  if (address === source.mailbox.toLowerCase()) return forwarded;
  const domain = address.slice(address.lastIndexOf("@") + 1);
  for (const sender of senders)
    if (
      sender.kind === "domain" &&
      (domain === sender.domain || domain.endsWith(`.${sender.domain}`))
    )
      return sender.domain;
  const bySubject = senders.some(
    (sender) => sender.kind === "forwarded" && sender.subject === source.subject,
  );
  return bySubject ? forwarded : domain;
}

/**
 * The fields the model copies from the message, without its labels and picks. The name and
 * note are compared apart, since their wording drifts.
 */
const copyOf = (item: ExtractedItem) =>
  JSON.stringify([
    item.amountText,
    item.feeText,
    item.totalText,
    item.statedIdrText,
    item.dateText,
    item.timeText,
    item.direction,
    item.parties.map((party) => party.text),
    item.accountText,
    item.referenceText,
  ]);

/** A tip reuses its ride's code, time and sum, so these may be all that tell them apart. */
const wordingOf = (item: ExtractedItem) =>
  JSON.stringify(
    [item.itemText, item.note].map((text) =>
      (text ?? "").trim().replace(/\s+/g, " ").toLowerCase(),
    ),
  );

function figuresOf(item: ExtractedItem): ReadonlyArray<Money> {
  const amount = parseMoney(item.amountText);
  if (!amount) return [];
  const beside = (text: string | null, currency: string) =>
    text === null ? null : parseMoney(text, currency);
  const total = beside(item.totalText, amount.currency);
  const fee = beside(item.feeText, amount.currency);
  const charged =
    fee && fee.currency === amount.currency
      ? { currency: amount.currency, amount: (amount.amount + fee.amount) as Minor }
      : null;
  const stated = beside(item.statedIdrText, "IDR");
  return [amount, total, charged, stated].filter(
    (figure): figure is Money => figure !== null && figure.amount > 0,
  );
}

const statedOf = (item: ExtractedItem) => {
  const stated = item.statedIdrText === null ? null : parseMoney(item.statedIdrText, "IDR");
  return stated?.currency === "IDR" ? stated.amount : null;
};

const reportOf = (sender: string | null, item: ExtractedItem) => ({
  sender,
  reference: referenceOf(item.referenceText),
  copy: copyOf(item),
  wording: wordingOf(item),
  figures: figuresOf(item),
  statedIdr: statedOf(item),
});

export function sightingOf(
  source: Source,
  item: ExtractedItem,
  resolved: ResolvedItem,
  senders: ReadonlyArray<Sender>,
): Sighting {
  const precision = writtenPrecision(item.dateText, item.timeText);
  return {
    ...reportOf(senderOf(source, senders), item),
    direction: resolved.direction,
    money: resolved.money,
    statedIdr: resolved.statedIdr,
    occurredAt: resolved.occurredAt,
    counterparty: resolved.counterparty,
    toTheSecond: precision === "second",
    dayOnly: precision === "day",
  };
}

const overlap = (a: ReadonlyArray<Money>, b: ReadonlyArray<Money>) =>
  a.some((one) =>
    b.some((other) => one.currency === other.currency && one.amount === other.amount),
  );

/** The rupiah a source stated for a foreign row. A market rate is an estimate and says nothing. */
const chargedIdr = (row: Transaction) =>
  row.idr?.rateSource === "statement" ? row.idr.amount : null;

const rowFigures = (row: Transaction): ReadonlyArray<Money> => {
  const charged = chargedIdr(row);
  return charged === null ? [row.money] : [row.money, { amount: charged, currency: "IDR" }];
};

/** A row and what each of its sources says about it. */
export function candidateOf(
  row: Transaction,
  sources: ReadonlyMap<string, SourceRecord>,
  senders: ReadonlyArray<Sender>,
): Candidate {
  const reports = [row.sourceId, ...row.alsoSourceIds].flatMap((id): Report[] => {
    const record = sources.get(id);
    if (!record) return [];
    const sender = senderOf(record.source, senders);
    const all = record.extraction?.items ?? [];
    // A row knows which item of its first source it is. A later source is asked for the
    // items whose figures meet the row's, and for all of them when none does.
    let mine = all.slice(row.itemIndex, row.itemIndex + 1);
    if (id !== row.sourceId) {
      const items = all.filter((item) => item.direction === row.direction);
      const met = items.filter((item) => overlap(figuresOf(item), rowFigures(row)));
      mine = met.length ? met : items;
    }
    if (!mine.length)
      return [{ sender, reference: null, copy: null, wording: null, figures: [], statedIdr: null }];
    return mine.map((item) => reportOf(sender, item));
  });
  const items = sources.get(row.sourceId)?.extraction?.items ?? [];
  const made = items[row.itemIndex];
  return {
    row,
    reports,
    dayOnly: made !== undefined && writtenPrecision(made.dateText, made.timeText) === "day",
    onlyItem: items.length <= 1,
  };
}

/**
 * The two would record the same money. `stated` is what the row's sources say the bank took:
 * two that state rupiah and differ are not the same, whatever the foreign sum.
 */
function equalMoney(item: Sighting, money: Money, stated: ReadonlyArray<Minor>): boolean {
  const { statedIdr } = item;
  if (item.money.currency === money.currency)
    return (
      item.money.amount === money.amount &&
      (statedIdr === null || !stated.length || stated.includes(statedIdr))
    );
  if (money.currency === "IDR") return statedIdr === money.amount;
  return item.money.currency === "IDR" && stated.includes(item.money.amount);
}

/** A reference short of this, or with no digit, turns up in names by chance. */
const insideAtLeast = 6;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function appearsIn(reference: string | null, name: string): boolean {
  if (reference === null || reference.length < insideAtLeast || !/\d/.test(reference)) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped(reference)}(?![\\p{L}\\p{N}])`, "iu").test(name);
}

const booking = /(?<![\p{L}\p{N}-])([a-z]{1,5}-)(?=[a-z]*\d)([a-z\d]{5,})(?![\p{L}\p{N}-])/giu;

/** Booking codes, as `A-7X00001` in `GRAB* A-7X00001`, each with the series it belongs to. */
const bookingsIn = (texts: ReadonlyArray<string | null>) =>
  texts.flatMap((text) =>
    [...(text ?? "").toUpperCase().matchAll(booking)].map(([code, prefix, rest]) => ({
      code,
      series: `${prefix}${rest!.length}`,
    })),
  );

/**
 * Two codes of one series name two purchases. Any other pair of marks may sit on one: a bank
 * numbers its transfers, and prints terminals, dates and cards beside a shop's name.
 */
function bookingsDiffer(
  a: ReadonlyArray<string | null>,
  b: ReadonlyArray<string | null>,
): boolean {
  const [mine, theirs] = [bookingsIn(a), bookingsIn(b)];
  return (
    mine.some(({ series }) => theirs.some((other) => other.series === series)) &&
    !mine.some(({ code }) => theirs.some((other) => other.code === code))
  );
}

const wordsOf = (name: string) => normalizeName(name).split(/[^\p{L}\p{N}]+/u);

/** Three letters or more, no digit, not a word unrelated payees share, and not the Owner. */
export function distinctiveWords(
  counterparty: string,
  ownerNames: ReadonlyArray<string>,
): ReadonlySet<string> {
  const own = new Set(ownerNames.flatMap(wordsOf));
  return new Set(
    wordsOf(counterparty).filter(
      (word) => word.length >= 3 && !/\d/.test(word) && !commonWords.has(word) && !own.has(word),
    ),
  );
}

type Facts = {
  readonly row: Transaction;
  readonly apart: number;
  /** Within an hour. Where one side prints no time, their local days are at most one apart. */
  readonly close: boolean;
  readonly sameSender: boolean;
  /** The same sender sent these very fields before. */
  readonly copied: boolean;
  /** And named the item the same, so this is one mail sent twice. */
  readonly resent: boolean;
  readonly sameReference: boolean;
  /** The references are equal, or one side's is a word in the other's counterparty. */
  readonly referenceFits: boolean;
  readonly bookingsDiffer: boolean;
  readonly equal: boolean;
  /** A figure one side prints is a figure the other prints. */
  readonly related: boolean;
  readonly sameCurrency: boolean;
  readonly sharedWord: boolean;
  /** Two rupiah sums at most a folded fee apart. */
  readonly nearRupiah: boolean;
};

type Context = { readonly ownerNames: ReadonlyArray<string>; readonly zone: TimeZone };

function factsOf(
  item: Sighting,
  { row, reports, dayOnly }: Candidate,
  { ownerNames, zone }: Context,
): Facts {
  const lower = (text: string | null) => text?.toLowerCase() ?? null;
  const references = [row.reference, ...reports.map((report) => report.reference)];
  const sameReference =
    item.reference !== null && references.some((other) => lower(other) === lower(item.reference));
  const theirs = reports.filter((report) => item.sender !== null && report.sender === item.sender);
  const words = distinctiveWords(item.counterparty, ownerNames);
  // A closed row keeps its market rate, so its sources are asked too.
  const stated = [chargedIdr(row), ...reports.map((report) => report.statedIdr)].filter(
    (amount) => amount !== null,
  );
  const apart = Math.abs(item.occurredAt - row.occurredAt);
  const days = daysBetween(localDate(item.occurredAt, zone), localDate(row.occurredAt, zone));
  return {
    row,
    apart,
    close: apart <= hourMs || ((item.dayOnly || dayOnly) && Math.abs(days) <= 1),
    sameSender: theirs.length > 0,
    copied: theirs.some((report) => report.copy === item.copy),
    resent: theirs.some((report) => report.copy === item.copy && report.wording === item.wording),
    sameReference,
    referenceFits:
      sameReference ||
      appearsIn(item.reference, row.counterparty) ||
      references.some((other) => appearsIn(other, item.counterparty)),
    bookingsDiffer: bookingsDiffer(
      [item.reference, item.counterparty],
      [...references, row.counterparty],
    ),
    equal: equalMoney(item, row.money, stated),
    related: overlap(
      [item.money, ...item.figures],
      [...rowFigures(row), ...reports.flatMap((report) => report.figures)],
    ),
    sameCurrency: item.money.currency === row.money.currency,
    sharedWord: [...distinctiveWords(row.counterparty, ownerNames)].some((word) => words.has(word)),
    nearRupiah:
      item.money.currency === "IDR" &&
      row.money.currency === "IDR" &&
      Math.abs(item.money.amount - row.money.amount) <= foldedFee,
  };
}

type Doubt = (facts: Facts) => boolean;

/** One sender may have sent the mail twice. This asks at a live row and at a deleted one. */
const maybeResent: Doubt = (f) =>
  f.copied || (f.sameSender && f.sameReference && f.equal && f.apart <= daysMs);

/** What is not proof but may be the same payment. Each line is a row of the table. */
const doubts: ReadonlyArray<Doubt> = [
  maybeResent,
  (f) => !f.sameSender && f.referenceFits && f.apart <= daysMs,
  (f) => !f.sameSender && f.equal && f.apart <= dayMs && !f.bookingsDiffer,
  (f) => !f.sameSender && (f.equal || f.related) && f.close,
  (f) => !f.sameSender && f.nearRupiah && f.sharedWord && f.close,
  (f) => !f.sameSender && !f.sameCurrency && f.sharedWord && f.close,
];

/** The Owner struck that payment, or one copy of it. Only its own mail should ask. */
const asksDeleted: Doubt = (f) =>
  maybeResent(f) ||
  (!f.sameSender && f.equal && (f.close || (f.referenceFits && f.apart <= daysMs)));

const isLive = (row: Transaction) => row.deletedAt === null;

/** A row that waits for anything but its rate is not settled enough to take a source. */
const takesLink = (row: Transaction) =>
  isLive(row) && (row.status === "posted" || row.pendingReason === "fx");

/** A deleted row whose mail another row took over, as "same payment" does, is that row now. */
const mergedAway = ({ row, onlyItem }: Candidate, all: ReadonlyArray<Candidate>) =>
  !isLive(row) &&
  onlyItem &&
  all.some((other) => other.row.id !== row.id && other.row.alsoSourceIds.includes(row.sourceId));

export function match(
  item: Sighting,
  candidates: ReadonlyArray<Candidate>,
  context: Context,
): Match {
  const facts = candidates
    .filter(
      (candidate) =>
        candidate.row.direction === item.direction && !mergedAway(candidate, candidates),
    )
    .map((candidate) => factsOf(item, candidate, context))
    .sort((a, b) => a.apart - b.apart || (a.row.id < b.row.id ? -1 : 1));

  // The bank sent the mail twice. The copy belongs to the row that has the first.
  const twice = item.toTheSecond ? facts.filter((f) => f.resent) : [];
  const referenced = facts.filter(
    (f) => !f.sameSender && f.equal && f.referenceFits && f.apart <= daysMs,
  );
  const proof = twice.length
    ? (twice.find((f) => takesLink(f.row)) ?? twice.find((f) => isLive(f.row)) ?? twice[0])
    : referenced.length === 1
      ? referenced[0]
      : undefined;
  if (proof && takesLink(proof.row)) return { kind: "link", row: proof.row };

  const rows = facts.filter(
    (f) => f === proof || (isLive(f.row) ? doubts.some((doubt) => doubt(f)) : asksDeleted(f)),
  );
  return rows.length ? { kind: "duplicate", rows: rows.map(({ row }) => row) } : { kind: "new" };
}

/** The rupiah a source says was taken, and the day it was. */
export type Charged = { readonly amount: Minor; readonly date: LocalDate } | null;

type SetTransaction = Extract<Edit, { op: "set"; entity: "transaction" }>;

/**
 * Adds sources to a row and fills an empty note. The row keeps its money, counterparty and
 * time. A stated rupiah figure replaces a market rate, since it is what the bank took.
 */
export function attach(
  row: Transaction,
  add: {
    readonly sourceIds: ReadonlyArray<string>;
    readonly note: string | null;
    readonly charged: Charged;
  },
): SetTransaction {
  const also = new Set([...row.alsoSourceIds, ...add.sourceIds]);
  also.delete(row.sourceId);
  const { charged } = add;
  const stated =
    charged !== null &&
    row.money.currency !== "IDR" &&
    row.idr?.rateSource !== "statement" &&
    row.idr?.rateSource !== "owner"
      ? charged
      : null;
  const rate = stated && impliedRate(row.money, stated.amount);
  return {
    op: "set",
    entity: "transaction",
    id: row.id,
    set: {
      alsoSourceIds: [...also],
      ...(row.note === null && add.note !== null ? { note: add.note } : {}),
      ...(stated && rate
        ? {
            idr: {
              amount: stated.amount,
              rate,
              rateDate: stated.date,
              rateSource: "statement" as const,
            },
          }
        : {}),
      ...(stated && rate && row.pendingReason === "fx"
        ? { status: "posted" as const, pendingReason: null }
        : {}),
    },
  };
}

/** The rupiah a row would count, when it is known. */
const rupiahOf = (row: Transaction) =>
  row.money.currency === "IDR" ? row.money.amount : (row.idr?.amount ?? null);

/** A market rate, or none yet, guesses at what the bank took. */
const estimated = (row: Transaction) =>
  row.money.currency !== "IDR" && (row.idr === null || row.idr.rateSource === "frankfurter");

/** The one with more money, since that one includes the fee. A tie keeps the row on record. */
function larger(onRecord: Transaction, pending: Transaction): Transaction {
  const [a, b] = [onRecord.money, pending.money];
  if (a.currency === b.currency && a.amount !== b.amount)
    return b.amount > a.amount ? pending : onRecord;
  // The rupiah decides between two currencies, or two rates for one sum. A rate beats none.
  const kept = rupiahOf(onRecord);
  const asked = rupiahOf(pending);
  return asked !== null && (kept === null || asked > kept) ? pending : onRecord;
}

/** The row "same payment" keeps when the Owner names none. */
const preferred = (onRecord: Transaction, pending: Transaction) =>
  estimated(onRecord) === estimated(pending)
    ? larger(onRecord, pending)
    : estimated(onRecord)
      ? pending
      : onRecord;

/**
 * The Owner's answer to a row pending as a duplicate. "Same payment" keeps one of the two,
 * deletes the other and moves its sources over. A deleted row, or one in a locked year, only
 * takes the sources, so it is the one that stays. When the other row waits as a duplicate too,
 * its question is still open, so the row kept goes on waiting.
 *
 * The edits hold whole source lists from what the caller read. Whoever commits them must pin
 * `head`, or a source that joined meanwhile is dropped.
 */
export function answerDuplicate(
  pending: Transaction,
  answer: { readonly sameAs: Transaction; readonly keep?: Transaction } | "another",
  context: {
    readonly now: number;
    readonly zone: TimeZone;
    readonly lockedYears: ReadonlyArray<number>;
  },
): ReadonlyArray<Edit> {
  const remove = (row: Transaction): SetTransaction => ({
    op: "set",
    entity: "transaction",
    id: row.id,
    set: { deletedAt: context.now },
  });
  const posted = (priced: boolean): SetTransaction["set"] =>
    priced
      ? { status: "posted", pendingReason: null }
      : { status: "pending", pendingReason: "fx" };
  const priced = (row: Transaction) => row.money.currency === "IDR" || row.idr !== null;

  if (answer === "another")
    return [{ op: "set", entity: "transaction", id: pending.id, set: posted(priced(pending)) }];

  const onRecord = answer.sameAs;
  if (onRecord.id === pending.id) return [];
  if (
    !isLive(onRecord) ||
    context.lockedYears.includes(taxYear(onRecord.occurredAt, context.zone))
  )
    return [
      remove(pending),
      attach(onRecord, {
        sourceIds: [pending.sourceId, ...pending.alsoSourceIds],
        note: null,
        charged: null,
      }),
    ];

  const chosen = answer.keep?.id ?? preferred(onRecord, pending).id;
  const [kept, gone] = chosen === pending.id ? [pending, onRecord] : [onRecord, pending];
  // A stated figure carries over only to the same foreign money.
  const stated = chargedIdr(gone);
  const sameForeign =
    gone.money.currency === kept.money.currency && gone.money.amount === kept.money.amount;
  const joined = attach(kept, {
    sourceIds: [gone.sourceId, ...gone.alsoSourceIds],
    note: gone.note,
    charged:
      stated !== null && sameForeign
        ? { amount: stated, date: localDate(gone.occurredAt, context.zone) }
        : null,
  });
  return [
    remove(gone),
    {
      ...joined,
      set: {
        ...joined.set,
        // What the Owner set on the row that goes is kept where the other has nothing.
        ...(kept.categoryOverrideId === null && gone.categoryOverrideId !== null
          ? { categoryOverrideId: gone.categoryOverrideId }
          : {}),
        ...(kept.accountId === null && gone.accountId !== null
          ? { accountId: gone.accountId }
          : {}),
        ...(kept.id === pending.id && onRecord.pendingReason !== "duplicate"
          ? posted(priced(pending) || "idr" in joined.set)
          : {}),
      },
    },
  ];
}
