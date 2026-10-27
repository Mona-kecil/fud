import { groups, type GroupId } from "./groups";
import { payeeKey } from "./payee";
import { defaultPreferences } from "./preferences";

const jakartaOffset = 7 * 60 * 60 * 1000;
const dayLength = 24 * 60 * 60 * 1000;

export type SignLevel = "above" | "far" | null;

export function signGap(amountMinor: number, usualMinor: number | null) {
  return usualMinor === null || usualMinor <= 0 ? null : amountMinor - usualMinor;
}

export function signLevel(amountMinor: number, usualMinor: number | null): SignLevel {
  const gap = signGap(amountMinor, usualMinor);
  if (gap === null || usualMinor === null) return null;
  // A Sign needs both a share and a sum, so a small habit takes no warning.
  if (gap >= usualMinor * 0.5 && gap >= 25_000_000) return "far";
  if (gap >= usualMinor * 0.1 && gap >= 5_000_000) return "above";
  return null;
}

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

export function validateToday(today: string) {
  if (
    today.length !== 10 ||
    !/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(today) ||
    Number(today.slice(8, 10)) > daysInMonth(today.slice(0, 7))
  ) {
    throw new Error("Use a valid date in YYYY-MM-DD form.");
  }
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

export function isBigPayment(
  transaction: Amount & { group: GroupId | null },
  bigThresholdMinor = defaultPreferences.bigThresholdMinor,
) {
  return (
    transaction.currency === "IDR" &&
    transaction.group !== "own" &&
    transaction.amountMinor >= bigThresholdMinor
  );
}

function everydayMinor(transaction: Amount & { group: GroupId | null; big: boolean }) {
  return transaction.big ? 0 : spentMinor(transaction);
}

function groupTransactions<T extends Transaction>(
  transactions: readonly T[],
  payees: ReadonlyMap<string, GroupId>,
  bigThresholdMinor: number,
) {
  return transactions.map((transaction) => {
    const group = payees.get(payeeKey(transaction.counterparty)) ?? null;
    return {
      ...transaction,
      group,
      big: isBigPayment({ ...transaction, group }, bigThresholdMinor),
    };
  });
}

function median(amounts: readonly number[]) {
  const sorted = [...amounts].sort((a, b) => a - b);
  return Math.round(
    (sorted[Math.floor(sorted.length / 2)] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2,
  );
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

const repeatingExcludedGroups: GroupId[] = groups
  .filter(({ repeats }) => !repeats)
  .map(({ id }) => id);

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

function cumulativeAmounts<T extends Transaction>(
  transactions: readonly T[],
  month: string,
  days: number,
  amountMinor: (transaction: T) => number,
) {
  const start = monthStart(month);
  const amounts = Array<number>(days).fill(0);
  for (const transaction of transactions) {
    const index = Math.floor((transaction.occurredAt - start) / dayLength);
    if (index >= 0 && index < days) amounts[index] += amountMinor(transaction);
  }
  let total = 0;
  return amounts.map((amount) => (total += amount));
}

function medianPace(history: readonly number[][], days: number) {
  return history.length < 3
    ? null
    : Array.from({ length: days }, (_, index) => {
        // The last day compares whole months, including prior months with more days.
        return median(
          history.map(
            (pace) => pace[index === days - 1 ? pace.length - 1 : Math.min(index, pace.length - 1)],
          ),
        );
      });
}

export function summarizeMonth<T extends Transaction>(
  transactions: T[],
  payees: ReadonlyMap<string, GroupId>,
  month: string,
  throughDay?: number,
  bigThresholdMinor = defaultPreferences.bigThresholdMinor,
) {
  const start = monthStart(month);
  const days = daysInMonth(month);
  const lastShownDay = Math.min(throughDay ?? days, days);
  const end = monthEnd(month, lastShownDay);
  const grouped = groupTransactions(transactions, payees, bigThresholdMinor);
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
    history.push(cumulativeAmounts(all, previous, daysInMonth(previous), everydayMinor));
  }
  const normalPace = medianPace(history, days);
  const currentPace = cumulativeAmounts(current, month, lastShownDay, everydayMinor);
  const spent = current.reduce((sum, transaction) => sum + spentMinor(transaction), 0);
  const everyday = currentPace[lastShownDay - 1];
  return {
    spentMinor: spent,
    everydayMinor: everyday,
    bigMinor: spent - everyday,
    normalMinor: normalPace?.[lastShownDay - 1] ?? null,
    pace: { everydayMinor: currentPace, normalMinor: normalPace },
    groups: [...totals.values()].sort((a, b) =>
      a.group === null ? 1 : b.group === null ? -1 : b.amountMinor - a.amountMinor,
    ),
    transactions: current,
    ungroupedPayees: ungrouped.size,
  };
}

function earliestTransactionMonth(transactions: readonly Transaction[]) {
  return transactions.reduce<string | null>((earliest, transaction) => {
    const month = jakartaDate(transaction.occurredAt).slice(0, 7);
    return earliest === null || month < earliest ? month : earliest;
  }, null);
}

function monthlyWindow(today: string, earliestMonth: string | null) {
  const windowStart = shiftMonth(today.slice(0, 7), -11);
  const startMonth =
    earliestMonth === null ? null : earliestMonth > windowStart ? earliestMonth : windowStart;
  return Array.from({ length: 12 }, (_, index) => shiftMonth(windowStart, index)).filter(
    (month) => startMonth !== null && month >= startMonth,
  );
}

export function summarizePayee<T extends Transaction>(
  transactions: readonly T[],
  group: GroupId | null,
  today: string,
  bigThresholdMinor = defaultPreferences.bigThresholdMinor,
) {
  const sorted = [...transactions].sort((a, b) => b.occurredAt - a.occurredAt);
  const debits = sorted.filter(
    ({ currency, direction }) => currency === "IDR" && direction === "debit",
  );
  const months = monthlyWindow(today, earliestTransactionMonth(sorted)).map((month) => ({
    month,
    amountMinor: 0,
  }));
  const monthIndexes = new Map(months.map(({ month }, index) => [month, index]));
  const cutoff = monthEnd(today.slice(0, 7), Number(today.slice(8, 10)));
  for (const transaction of sorted) {
    const index = monthIndexes.get(jakartaDate(transaction.occurredAt).slice(0, 7));
    if (index !== undefined && transaction.occurredAt < cutoff) {
      months[index].amountMinor += netMinor(transaction);
    }
  }
  return {
    today,
    group,
    spentMinor: sorted.reduce((sum, transaction) => sum + netMinor(transaction), 0),
    count: sorted.length,
    averageDebitMinor:
      debits.length === 0
        ? null
        : Math.round(debits.reduce((sum, { amountMinor }) => sum + amountMinor, 0) / debits.length),
    firstDate: sorted.length === 0 ? null : jakartaDate(sorted.at(-1)!.occurredAt),
    latestDate: sorted.length === 0 ? null : jakartaDate(sorted[0].occurredAt),
    months,
    transactions: sorted.map((transaction) => ({
      ...transaction,
      group,
      big: isBigPayment({ ...transaction, group }, bigThresholdMinor),
    })),
  };
}

export function summarizeTrends(
  transactions: readonly Transaction[],
  payees: ReadonlyMap<string, GroupId>,
  today: string,
  earliestMonth: string | null = earliestTransactionMonth(transactions),
  bigThresholdMinor = defaultPreferences.bigThresholdMinor,
) {
  const currentMonth = today.slice(0, 7);
  const days = daysInMonth(currentMonth);
  const throughDay = Number(today.slice(8, 10));
  const grouped = groupTransactions(transactions, payees, bigThresholdMinor);
  const months = monthlyWindow(today, earliestMonth).map((month) => ({
    month,
    spentMinor: 0,
    everydayMinor: 0,
    bigMinor: 0,
    partial: month === currentMonth,
  }));
  const monthIndexes = new Map(months.map(({ month }, index) => [month, index]));
  const groupAmounts = new Map<GroupId | null, number[]>();
  const qualifyingMonths = new Map<string, typeof grouped>();
  const historyStart = shiftMonth(currentMonth, -6);
  const cutoff = monthEnd(currentMonth, throughDay);
  for (const transaction of grouped) {
    if (transaction.occurredAt >= cutoff) continue;
    const month = jakartaDate(transaction.occurredAt).slice(0, 7);
    const index = monthIndexes.get(month);
    if (index === undefined) continue;
    if (month >= historyStart && month < currentMonth) {
      const rows = qualifyingMonths.get(month) ?? [];
      rows.push(transaction);
      qualifyingMonths.set(month, rows);
    }
    if (transaction.currency !== "IDR" || transaction.group === "own") continue;
    const amount = spentMinor(transaction);
    months[index].spentMinor += amount;
    months[index][transaction.big ? "bigMinor" : "everydayMinor"] += amount;
    const amounts = groupAmounts.get(transaction.group) ?? Array<number>(months.length).fill(0);
    amounts[index] += amount;
    groupAmounts.set(transaction.group, amounts);
  }
  return {
    today,
    months,
    groups: [...groups.map(({ id }) => id), null]
      .filter((group) => groupAmounts.has(group))
      .map((group) => {
        const amounts = groupAmounts.get(group)!;
        const history = [...qualifyingMonths].map(([month, rows]) =>
          cumulativeAmounts(rows, month, daysInMonth(month), (transaction) =>
            transaction.group === group ? spentMinor(transaction) : 0,
          ),
        );
        return {
          group,
          amountMinor: amounts.at(-1) ?? 0,
          usualMinor: medianPace(history, days)?.[throughDay - 1] ?? null,
          months: amounts,
        };
      }),
  };
}

export function groupsAgainstUsual(
  transactions: readonly Transaction[],
  payees: ReadonlyMap<string, GroupId>,
  month: string,
  throughDay?: number,
): { group: GroupId | null; amountMinor: number; usualMinor: number | null }[] {
  const day = Math.min(throughDay ?? daysInMonth(month), daysInMonth(month));
  const start = monthStart(shiftMonth(month, -6));
  const end = monthEnd(month, day);
  const window = transactions.filter(({ occurredAt }) => occurredAt >= start && occurredAt < end);
  const today = `${month}-${String(day).padStart(2, "0")}`;
  return summarizeTrends(window, payees, today)
    .groups.filter(({ amountMinor, usualMinor }) => amountMinor !== 0 || usualMinor !== null)
    .map(({ group, amountMinor, usualMinor }) => ({ group, amountMinor, usualMinor }));
}
