// One read email becomes the edits that record it. Pure: no I/O, no clock, no random ids.
import { localDate, taxYear } from "../core/calendar.ts";
import type { Edit } from "../core/commit.ts";
import { appearsVerbatim, ground } from "../core/ground.ts";
import {
  attach,
  candidateOf,
  match,
  matchDays,
  sightingOf,
  type Sighting,
} from "../core/match.ts";
import { impliedRate, toIdr } from "../core/convert.ts";
import type {
  Account,
  Category,
  Direction,
  LocalDate,
  Payee,
  Settings,
  Source,
  SourceRecord,
  Transaction,
} from "../core/model.ts";
import { isUnresolvable, payeeKey, resolveItem, type ResolvedItem } from "../core/resolve.ts";
import {
  AiUnreadable,
  type Basis,
  type Nearby,
  type NearbyQuery,
  type Rate,
} from "../core/services.ts";
import type { Extracted } from "./extract.ts";

export type GmailSource = Extract<Source, { kind: "gmail" }>;

/** What `extract` said about an email. */
export type Reading = Extracted | AiUnreadable;

/** Everything read from the Store for one email. */
export type Ledger = {
  readonly basis: Basis;
  readonly nearby: Nearby;
  /** The sources behind `nearby.rows`. */
  readonly sources: ReadonlyArray<SourceRecord>;
};

/** An item that names an amount, a party and a date. No other can make a row. */
export type ReadItem = {
  readonly index: number;
  readonly resolved: ResolvedItem;
  readonly sighting: Sighting;
  readonly grounded: boolean;
  /** The note or the item's name. A note the message does not print is left out. */
  readonly note: string | null;
  readonly date: LocalDate;
};

/** A ride's note joins its two lines with an arrow the message does not print. */
function printed(note: string, source: Extracted["redacted"]) {
  const parts = [source.text, source.subject, source.sender];
  return note
    .split(" -> ")
    .every((line) => parts.some((part) => appearsVerbatim(part, line)));
}

export function readItems(
  source: GmailSource,
  reading: Reading,
  settings: Settings,
): ReadonlyArray<ReadItem> {
  if (reading instanceof AiUnreadable) return [];
  const { ownerNames, zone } = settings;
  return reading.extraction.items.flatMap((item, index) => {
    const resolved = resolveItem(item, { ownerNames, receivedAt: source.receivedAt, zone });
    if (isUnresolvable(resolved)) return [];
    const note =
      resolved.note !== null && printed(resolved.note, reading.redacted) ? resolved.note : null;
    return {
      index,
      resolved,
      sighting: sightingOf(source, item, resolved, settings.senders),
      grounded: ground(item, resolved.party.text, reading.redacted).passed,
      note: note ?? resolved.itemText,
      date: localDate(resolved.occurredAt, zone),
    };
  });
}

export const rateKey = (currency: string, date: LocalDate) => `${currency} ${date}`;

const windowMs = matchDays * 86_400_000;

const unique = <A>(values: ReadonlyArray<A>) => [...new Set(values)];

/** What to read from the Store and which rates to ask for. */
export function lookupsFor(items: ReadonlyArray<ReadItem>): {
  readonly nearby: NearbyQuery;
  readonly rates: ReadonlyArray<{ readonly currency: string; readonly date: LocalDate }>;
} {
  const foreign = items.filter(
    ({ resolved }) => resolved.money.currency !== "IDR" && resolved.statedIdr === null,
  );
  return {
    nearby: {
      windows: items.map(({ resolved }) => ({
        from: resolved.occurredAt - windowMs,
        before: resolved.occurredAt + windowMs + 1,
      })),
      payeeKeys: unique(items.map(({ resolved }) => payeeKey(resolved.counterparty))),
    },
    rates: [
      ...new Map(
        foreign.map(({ resolved, date }) => {
          const { currency } = resolved.money;
          return [rateKey(currency, date), { currency, date }];
        }),
      ).values(),
    ],
  };
}

/** The rupiah for a foreign item. The figure the bank states beats a market rate. */
function priced(
  { resolved, date }: ReadItem,
  rates: ReadonlyMap<string, Rate | null>,
): Transaction["idr"] {
  const { money, statedIdr } = resolved;
  if (money.currency === "IDR") return null;
  if (statedIdr !== null) {
    const rate = impliedRate(money, statedIdr);
    return rate === null
      ? null
      : { amount: statedIdr, rate, rateDate: date, rateSource: "statement" };
  }
  const quoted = rates.get(rateKey(money.currency, date));
  if (!quoted) return null;
  const amount = toIdr(money, quoted.rate);
  return amount === null
    ? null
    : { amount, rate: quoted.rate, rateDate: quoted.date, rateSource: "frankfurter" };
}

/** The last four digits, when the message prints them and masks nothing after them. */
export const lastFour = (accountText: string | null) =>
  /(\d{4})(?![\s\S]*(?:\d|\*|•|x{2}))/i.exec(accountText ?? "")?.[1] ?? null;

function accountFor(accounts: ReadonlyArray<Account>, accountText: string | null): string | null {
  const last4 = lastFour(accountText);
  if (last4 === null) return null;
  const fit = accounts.filter((entry) => entry.archivedAt === null && entry.last4 === last4);
  return fit.length === 1 ? fit[0]!.id : null;
}

/**
 * What an item teaches about its payee. A sure pick becomes the category, any other pick the
 * suggestion. Spending for money in or income for money out is never sure.
 */
function categorized(
  payee: Payee,
  resolved: ResolvedItem,
  categories: ReadonlyArray<Category>,
): Payee {
  if (payee.categoryId !== null) return payee;
  const picked = categories.find(
    (entry) =>
      entry.id === resolved.suggestedCategoryId &&
      entry.archivedAt === null &&
      entry.kind !== "internal",
  );
  if (!picked) return payee;
  const fitting: Direction = picked.kind === "spending" ? "out" : "in";
  return resolved.categorySure && resolved.direction === fitting
    ? { ...payee, categoryId: picked.id, suggestedCategoryId: null }
    : { ...payee, suggestedCategoryId: picked.id };
}

/**
 * The edits for one email. The source always lands, so an email is read once. Each item then
 * ends as a new row, a second source on a row, or neither: an item nobody can date or price,
 * or one dated in a locked year, leaves its source unrecorded.
 *
 * A row waits for one reason only. The first that applies wins:
 * 1. grounding: the figures may be invented, so nothing built on them can be trusted, and
 *    matching them could hide a real payment inside another row.
 * 2. duplicate: only the Owner can answer it.
 * 3. fx: cron answers it, and the answer to 2 leads here when the rate is still missing.
 */
export function planRecord(input: {
  readonly sourceId: string;
  readonly source: GmailSource;
  readonly reading: Reading;
  readonly ledger: Ledger;
  /** By `rateKey`. A missing or null rate leaves the row pending. */
  readonly rates: ReadonlyMap<string, Rate | null>;
  readonly transactionId: (itemIndex: number) => string;
  readonly now: number;
}): ReadonlyArray<Edit> {
  const { sourceId, source, reading, ledger, rates, transactionId, now } = input;
  const { settings, categories, accounts, taxYears } = ledger.basis;
  const edits: Edit[] = [
    {
      op: "create",
      entity: "source",
      row: {
        id: sourceId,
        source,
        extraction: reading instanceof AiUnreadable ? null : reading.extraction,
        createdAt: now,
      },
    },
  ];

  const sources = new Map(ledger.sources.map((record) => [record.id, record]));
  const candidates = ledger.nearby.rows.map((row) => candidateOf(row, sources, settings.senders));
  const locked = new Set(taxYears.filter((year) => year.lockedAt !== null).map(({ year }) => year));
  const closed = (instant: number) => locked.has(taxYear(instant, settings.zone));
  const payees = new Map(ledger.nearby.payees.map((payee) => [payee.key, payee]));
  /** Rows this email has joined. A charge takes one receipt from a sender. */
  const joined = new Set<string>();

  for (const item of readItems(source, reading, settings)) {
    const { resolved, sighting, grounded, note } = item;
    const found = grounded
      ? match(
          sighting,
          candidates.filter(({ row }) => !joined.has(row.id)),
          settings,
        )
      : ({ kind: "new" } as const);
    const idr = priced(item, rates);

    if (found.kind === "link") {
      joined.add(found.row.id);
      // A row in a locked year takes the mail and nothing that moves money or text.
      const frozen = closed(found.row.occurredAt);
      edits.push(
        attach(found.row, {
          sourceIds: [sourceId],
          note: frozen ? null : note,
          charged:
            frozen || resolved.statedIdr === null
              ? null
              : { amount: resolved.statedIdr, date: item.date },
        }),
      );
      continue;
    }
    if (closed(resolved.occurredAt)) continue;

    const pendingReason = !grounded
      ? "grounding"
      : found.kind === "duplicate"
        ? "duplicate"
        : resolved.money.currency !== "IDR" && idr === null
          ? "fx"
          : null;
    const key = payeeKey(resolved.counterparty);
    edits.push({
      op: "create",
      entity: "transaction",
      row: {
        id: transactionId(item.index),
        sourceId,
        itemIndex: item.index,
        alsoSourceIds: [],
        status: pendingReason === null ? "posted" : "pending",
        pendingReason,
        occurredAt: resolved.occurredAt,
        money: resolved.money,
        idr,
        direction: resolved.direction,
        payeeKey: key,
        counterparty: resolved.counterparty,
        accountId: accountFor(accounts, resolved.accountText),
        categoryOverrideId: null,
        reference: sighting.reference,
        bankTransfer: resolved.bankTransfer,
        note,
        deletedAt: null,
      },
    });

    if (!grounded) continue;
    const payee = payees.get(key) ?? { key, categoryId: null, suggestedCategoryId: null };
    const { categoryId, suggestedCategoryId } = categorized(payee, resolved, categories);
    payees.set(key, { key, categoryId, suggestedCategoryId });
    edits.push({ op: "set", entity: "payee", key, set: { categoryId, suggestedCategoryId } });
  }
  return edits;
}
