import type { resolveCategories } from "./groupSuggestion";
import type { Transaction } from "./model";
import { payeeKey } from "./payee";
import { groupsAgainstUsual, monthEnd, repeatingPayments, summarizeMonth } from "./spendingRules";

export type MonthPeriod = { month: string; throughDay?: number };

export function monthOverview<T extends Transaction>(
  transactions: T[],
  { month, throughDay }: MonthPeriod,
  { effective, suggestions }: ReturnType<typeof resolveCategories>,
  ends: ReadonlyMap<string, number>,
) {
  const summary = summarizeMonth(transactions, effective, month, throughDay);
  const names = new Set(summary.transactions.map(({ counterparty }) => payeeKey(counterparty)));
  return {
    ...summary,
    against: groupsAgainstUsual(transactions, effective, month, throughDay),
    repeating: repeatingPayments(transactions, effective, monthEnd(month, throughDay), ends),
    suggestions: [...names].flatMap((name) => {
      const group = suggestions.get(name);
      return group ? [{ name, group }] : [];
    }),
  };
}
