import type { SpendingPolicy } from "../domain/spendingPolicy";
import { daysFor, type MonthTransaction } from "./month";
import { signLevel } from "../domain/spendingRules";

export type SpendingDay = ReturnType<typeof daysFor>[number];

export function journalFor(
  transactions: MonthTransaction[],
  date: string,
  totals?: { date: string; spentMinor: number }[],
) {
  const days = daysFor(transactions);
  for (const day of days) {
    const total = totals?.find((row) => row.date === day.date);
    if (total) day.amountMinor = total.spentMinor;
  }
  const today = days.find((day) => day.date === date) ?? { date, amountMinor: 0, transactions: [] };
  return { today, days: days.slice(0, 3) };
}

export function dailyMood(
  day: SpendingDay,
  unseen: ReadonlySet<string>,
  spentMinor: number,
  usualMinor: number | null,
  rules?: SpendingPolicy,
) {
  if (day.transactions.some(({ _id }) => unseen.has(_id))) return "new";
  if (day.amountMinor <= 0) return "quiet";
  if (usualMinor === null || usualMinor <= 0) return "active";
  return signLevel(spentMinor, usualMinor, rules) ? "above" : "usual";
}
