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

export function daysInMonth(month: string) {
  return (monthEnd(month) - monthStart(month)) / dayLength;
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

export type RepeatingPayment = {
  name: string;
  counterparty: string;
  group: GroupId | null;
  currency: string;
  amountMinor: number;
  lastPaidAt: number;
  nextDate: string;
};

const repeatingExcludedGroups: GroupId[] = [
  "own",
  "food",
  "groceries",
  "transport",
  "shopping",
  "wallets",
];

export function repeatingPayments(
  transactions: Transaction[],
  payees: ReadonlyMap<string, GroupId>,
  asOf: number,
  ends: ReadonlyMap<string, number> = new Map(),
): RepeatingPayment[] {
  const debits = new Map<string, Transaction[]>();
  for (const transaction of transactions) {
    if (transaction.direction !== "debit" || transaction.occurredAt >= asOf) continue;
    const key = JSON.stringify([payeeKey(transaction.counterparty), transaction.currency]);
    const pair = debits.get(key) ?? [];
    pair.push(transaction);
    debits.set(key, pair);
  }
  const repeating: RepeatingPayment[] = [];
  for (const [key, payments] of debits) {
    payments.sort((a, b) => b.occurredAt - a.occurredAt);
    const [latest, previous] = payments;
    if (!previous || asOf - latest.occurredAt > 45 * dayLength) continue;
    const endedAt = ends.get(key);
    if (endedAt !== undefined && latest.occurredAt <= endedAt) continue;
    const interval = latest.occurredAt - previous.occurredAt;
    if (
      latest.amountMinor !== previous.amountMinor ||
      interval < 25 * dayLength ||
      interval > 38 * dayLength
    )
      continue;
    const name = payeeKey(latest.counterparty);
    const group = payees.get(name) ?? null;
    if (group !== null && repeatingExcludedGroups.includes(group)) continue;
    const lastDate = jakartaDate(latest.occurredAt);
    const nextMonth = shiftMonth(lastDate.slice(0, 7), 1);
    const nextDay = Math.min(Number(lastDate.slice(8, 10)), daysInMonth(nextMonth));
    repeating.push({
      name,
      counterparty: latest.counterparty,
      group,
      currency: latest.currency,
      amountMinor: latest.amountMinor,
      lastPaidAt: latest.occurredAt,
      nextDate: `${nextMonth}-${String(nextDay).padStart(2, "0")}`,
    });
  }
  return repeating.sort(
    (a, b) => a.nextDate.localeCompare(b.nextDate) || a.name.localeCompare(b.name),
  );
}

function cumulativeSpent(
  transactions: (Transaction & { group: GroupId | null })[],
  month: string,
  days: number,
) {
  const start = monthStart(month);
  const amounts = Array<number>(days).fill(0);
  for (const transaction of transactions) {
    const index = Math.floor((transaction.occurredAt - start) / dayLength);
    if (index >= 0 && index < days) amounts[index] += spentMinor(transaction);
  }
  let total = 0;
  return amounts.map((amount) => (total += amount));
}

export function summarizeMonth<T extends Transaction>(
  transactions: T[],
  payees: ReadonlyMap<string, GroupId>,
  month: string,
  throughDay?: number,
) {
  const start = monthStart(month);
  const days = daysInMonth(month);
  const lastShownDay = Math.min(throughDay ?? days, days);
  const end = monthEnd(month, lastShownDay);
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
  const history: number[][] = [];
  for (let offset = -6; offset < 0; offset++) {
    const previous = shiftMonth(month, offset);
    const previousStart = monthStart(previous);
    const previousEnd = monthEnd(previous);
    const all = grouped.filter(
      (transaction) =>
        transaction.occurredAt >= previousStart && transaction.occurredAt < previousEnd,
    );
    if (all.length === 0) continue;
    history.push(cumulativeSpent(all, previous, daysInMonth(previous)));
  }
  const normalPace =
    history.length < 3
      ? null
      : Array.from({ length: days }, (_, index) => {
          // The last day compares whole months, including prior months with more days.
          const amounts = history
            .map(
              (pace) =>
                pace[index === days - 1 ? pace.length - 1 : Math.min(index, pace.length - 1)],
            )
            .sort((a, b) => a - b);
          return Math.round(
            (amounts[Math.floor(amounts.length / 2)] +
              amounts[Math.floor((amounts.length - 1) / 2)]) /
              2,
          );
        });
  const currentPace = cumulativeSpent(current, month, lastShownDay);
  return {
    spentMinor: currentPace[lastShownDay - 1],
    normalMinor: normalPace?.[lastShownDay - 1] ?? null,
    pace: { spentMinor: currentPace, normalMinor: normalPace },
    groups: [...totals.values()].sort((a, b) =>
      a.group === null ? 1 : b.group === null ? -1 : b.amountMinor - a.amountMinor,
    ),
    transactions: current,
    ungroupedPayees: ungrouped.size,
  };
}
