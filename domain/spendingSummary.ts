import type { GroupId } from "./groups";
import { countsInSpent, jakartaDate, spentMinor } from "./spendingRules";

type Row = Parameters<typeof spentMinor>[0] & { occurredAt: number };

// Deliberately aggregate here, before data crosses the agent boundary.
export function spendingSummary(rows: readonly Row[]) {
  const days = new Map<string, number>();
  const groups = new Map<GroupId | null, number>();
  let paymentsMinor = 0;
  let refundsMinor = 0;
  let count = 0;
  for (const row of rows) {
    if (!countsInSpent(row)) continue;
    const date = jakartaDate(row.occurredAt);
    const amount = spentMinor(row);
    if (row.direction === "credit") refundsMinor -= amount;
    else paymentsMinor += amount;
    count++;
    days.set(date, (days.get(date) ?? 0) + amount);
    groups.set(row.group, (groups.get(row.group) ?? 0) + amount);
  }
  return {
    currency: "IDR",
    amountUnit: "hundredths",
    timeZone: "Asia/Jakarta",
    count,
    spentMinor: paymentsMinor - refundsMinor,
    paymentsMinor,
    refundsMinor,
    days: [...days]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, spentMinor]) => ({ date, spentMinor })),
    groups: [...groups]
      .map(([group, spentMinor]) => ({ group, spentMinor }))
      .sort((a, b) => b.spentMinor - a.spentMinor),
  };
}

export function shiftDate(date: string, days: number) {
  return new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
}

export function comparisonWindow(through: string, days: number) {
  return {
    previousFrom: shiftDate(through, 1 - days * 2),
    from: shiftDate(through, 1 - days),
    before: shiftDate(through, 1),
  };
}

// Adjacent Jakarta calendar periods. A missing import must never look like a saving.
export function compareSpending(rows: readonly Row[], through: string, days: number) {
  const { previousFrom, from, before } = comparisonWindow(through, days);
  const currentRows: Row[] = [],
    previousRows: Row[] = [];
  for (const row of rows) {
    const date = jakartaDate(row.occurredAt);
    if (date < previousFrom || date >= before) continue;
    (date >= from ? currentRows : previousRows).push(row);
  }
  const period = (start: string, end: string, entries: Row[]) => {
    const { count, spentMinor, refundsMinor, paymentsMinor, groups } = spendingSummary(entries);
    return { from: start, before: end, count, spentMinor, refundsMinor, paymentsMinor, groups };
  };
  const current = period(from, before, currentRows);
  const previous = period(previousFrom, from, previousRows);
  const comparable = Boolean(current.count && previous.count);
  const deltaMinor = comparable ? current.spentMinor - previous.spentMinor : null;
  const groups = new Map<GroupId | null, number>();
  if (comparable) {
    for (const row of current.groups) groups.set(row.group, row.spentMinor);
    for (const row of previous.groups)
      groups.set(row.group, (groups.get(row.group) ?? 0) - row.spentMinor);
  }
  const changes = [...groups]
    .map(([group, deltaMinor]) => ({ group, deltaMinor }))
    .filter((row) => row.deltaMinor !== 0)
    .sort((a, b) => Math.abs(b.deltaMinor) - Math.abs(a.deltaMinor));
  return {
    currency: "IDR",
    amountUnit: "hundredths",
    timeZone: "Asia/Jakarta",
    current,
    previous,
    deltaMinor,
    changes,
  };
}
