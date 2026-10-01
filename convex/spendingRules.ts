import type { GroupId } from "./groups";
import { payeeKey } from "./payee";

const jakartaOffset = 7 * 60 * 60 * 1000;
const dayLength = 24 * 60 * 60 * 1000;

export function isMonth(value: string) {
  return value.length === 7 && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

export function jakartaDate(timestamp: number) {
  return new Date(timestamp + jakartaOffset).toISOString().slice(0, 10);
}

export function shiftMonth(month: string, offset: number) {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}

export function monthStart(month: string) {
  return Date.parse(`${month}-01T00:00:00+07:00`);
}

export function monthEnd(month: string, throughDay?: number) {
  const next = new Date(`${month}-01T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const end = next.getTime() - jakartaOffset;
  return throughDay === undefined ? end : Math.min(end, monthStart(month) + throughDay * dayLength);
}

type Amount = {
  amountMinor: number;
  currency: string;
  direction: "debit" | "credit";
};
type Transaction = Amount & { counterparty: string; occurredAt: number };

export function netMinor(transaction: Amount) {
  if (transaction.currency !== "IDR") return 0;
  return transaction.direction === "debit" ? transaction.amountMinor : -transaction.amountMinor;
}

export function spentMinor(transaction: Amount & { group: GroupId | null }) {
  return transaction.group === "own" ? 0 : netMinor(transaction);
}

export function summarizeMonth<T extends Transaction>(
  transactions: T[],
  payees: ReadonlyMap<string, GroupId>,
  month: string,
  throughDay?: number,
) {
  const start = monthStart(month);
  const end = monthEnd(month);
  const grouped = transactions.map((transaction) => ({
    ...transaction,
    group: payees.get(payeeKey(transaction.counterparty)) ?? null,
  }));
  const current = grouped
    .filter((transaction) => transaction.occurredAt >= start && transaction.occurredAt < end)
    .sort((a, b) => b.occurredAt - a.occurredAt);
  const totals = new Map<
    GroupId | null,
    { group: GroupId | null; amountMinor: number; count: number }
  >();
  const ungrouped = new Set<string>();
  for (const transaction of current) {
    const total = totals.get(transaction.group) ?? {
      group: transaction.group,
      amountMinor: 0,
      count: 0,
    };
    total.amountMinor += netMinor(transaction);
    total.count++;
    totals.set(transaction.group, total);
    if (transaction.group === null) ungrouped.add(payeeKey(transaction.counterparty));
  }
  const history: number[] = [];
  for (let offset = -6; offset < 0; offset++) {
    const previous = shiftMonth(month, offset);
    const previousStart = monthStart(previous);
    const previousEnd = monthEnd(previous);
    const all = grouped.filter(
      (transaction) =>
        transaction.occurredAt >= previousStart && transaction.occurredAt < previousEnd,
    );
    if (all.length === 0) continue;
    const cutoff = monthEnd(previous, throughDay);
    history.push(
      all.reduce(
        (sum, transaction) => sum + (transaction.occurredAt < cutoff ? spentMinor(transaction) : 0),
        0,
      ),
    );
  }
  history.sort((a, b) => a - b);
  const middle = Math.floor(history.length / 2);
  return {
    spentMinor: current.reduce((sum, transaction) => sum + spentMinor(transaction), 0),
    normalMinor:
      history.length < 3
        ? null
        : Math.round((history[middle] + history[Math.floor((history.length - 1) / 2)]) / 2),
    groups: [...totals.values()].sort((a, b) =>
      a.group === null ? 1 : b.group === null ? -1 : b.amountMinor - a.amountMinor,
    ),
    transactions: current,
    ungroupedPayees: ungrouped.size,
  };
}
