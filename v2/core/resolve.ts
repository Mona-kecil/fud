import { Schema } from "effect";
import { parseWrittenDateTime } from "./calendar.ts";
import { parseMoney } from "./money.ts";
import {
  Minor,
  type Direction,
  type ExtractedItem,
  type Money,
  type Party,
  type PartyRole,
  type TimeZone,
} from "./model.ts";

export const Unresolvable = Schema.TaggedStruct("Unresolvable", {
  reason: Schema.Literals([
    "amount",
    "fee",
    "feeCurrency",
    "total",
    "statedIdr",
    "date",
    "counterparty",
  ]),
  text: Schema.NullOr(Schema.String),
});
export type Unresolvable = typeof Unresolvable.Type;

export const isUnresolvable = (value: unknown): value is Unresolvable =>
  Schema.is(Unresolvable)(value);

export type ResolvedItem = {
  readonly money: Money;
  readonly statedIdr: Minor | null;
  readonly direction: Direction;
  readonly counterparty: string;
  readonly party: Party;
  readonly occurredAt: number;
  readonly dateFromReceipt: boolean;
  readonly reference: string | null;
  readonly bankTransfer: boolean;
  readonly accountText: string | null;
  readonly suggestedCategoryId: string | null;
  readonly categorySure: boolean;
  readonly itemText: string | null;
  readonly note: string | null;
};

export const normalizeName = (value: string) =>
  value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/** What rows group by. V1's rule, so new rows join migrated ones. */
export function payeeKey(counterparty: string): string {
  const name = counterparty.trim().replace(/\s+/g, " ");
  // Grab appends a booking code to each charge.
  return (/^GRAB\*/i.test(name) ? "Grab" : name).toUpperCase();
}

export function pickCounterparty(
  parties: ReadonlyArray<Party>,
  direction: Direction,
  ownerNames: ReadonlyArray<string>,
): Party | null {
  const own = new Set(ownerNames.map(normalizeName));
  const others = parties.filter((party) => !own.has(normalizeName(party.text)));
  // A transfer between the Owner's own accounts names only the Owner.
  const named = others.length ? others : parties;
  const preferred: PartyRole[] = direction === "out" ? ["merchant", "payee"] : ["payer"];
  for (const role of preferred) {
    const match = named.find((party) => party.role === role);
    if (match) return match;
  }
  return named.find((party) => party.role !== "bank") ?? named[0] ?? null;
}

const fail = (reason: Unresolvable["reason"], text: string | null): Unresolvable =>
  Unresolvable.make({ reason, text });

function resolveMoney(
  item: ExtractedItem,
): { money: Money; statedIdr: Minor | null } | Unresolvable {
  const amount = parseMoney(item.amountText);
  if (!amount || amount.amount <= 0) return fail("amount", item.amountText);
  let money = amount;
  if (item.totalText !== null) {
    const total = parseMoney(item.totalText, amount.currency);
    if (!total) return fail("total", item.totalText);
    money = total;
  } else if (item.feeText !== null) {
    const fee = parseMoney(item.feeText, amount.currency);
    if (!fee) return fail("fee", item.feeText);
    if (fee.currency !== amount.currency) return fail("feeCurrency", item.feeText);
    money = { amount: Minor.make(amount.amount + fee.amount), currency: amount.currency };
  }
  let statedIdr: Minor | null = null;
  if (item.statedIdrText !== null) {
    const stated = parseMoney(item.statedIdrText, "IDR");
    if (!stated || stated.currency !== "IDR") return fail("statedIdr", item.statedIdrText);
    statedIdr = money.currency === "IDR" ? null : stated.amount;
  }
  return { money, statedIdr };
}

export function resolveItem(
  item: ExtractedItem,
  context: { ownerNames: ReadonlyArray<string>; receivedAt: number; zone: TimeZone },
): ResolvedItem | Unresolvable {
  const amounts = resolveMoney(item);
  if (isUnresolvable(amounts)) return amounts;
  const party = pickCounterparty(item.parties, item.direction, context.ownerNames);
  if (!party) return fail("counterparty", null);
  let occurredAt = context.receivedAt;
  let dateFromReceipt = true;
  if (item.dateText !== null) {
    const parsed = parseWrittenDateTime(item.dateText, item.timeText, {
      zone: context.zone,
      receivedAt: context.receivedAt,
    });
    if (parsed === null) return fail("date", item.dateText);
    occurredAt = parsed;
    dateFromReceipt = false;
  }
  return {
    ...amounts,
    direction: item.direction,
    counterparty: party.text,
    party,
    occurredAt,
    dateFromReceipt,
    reference: item.referenceText,
    bankTransfer: item.bankTransfer,
    accountText: item.accountText,
    suggestedCategoryId: item.suggestedCategoryId,
    categorySure: item.categorySure,
    itemText: item.itemText,
    note: item.note,
  };
}
