import type { SpendingPolicy } from "./spendingPolicy";
import { compact } from "./money";
import { resolveCategories, type CategoryHints } from "./groupSuggestion";
import { jakartaDate, signLevel, summarizeMonth, needsTransferCheck } from "./spendingRules";

export type FarAboveAlert = {
  today: string;
  spentMinor: number;
  usualMinor: number;
};

export function evaluateAlert(
  transactions: Parameters<typeof summarizeMonth>[0],
  payees: Parameters<typeof summarizeMonth>[1],
  now: number,
  rules?: SpendingPolicy,
  hints?: CategoryHints,
): FarAboveAlert | null {
  const today = jakartaDate(now);
  const {
    spentMinor,
    usualSpentMinor,
    transactions: current,
  } = summarizeMonth(
    transactions,
    resolveCategories(transactions, payees, hints).effective,
    today.slice(0, 7),
    Number(today.slice(8, 10)),
  );
  // Keep the reported total intact, but never let an unconfirmed transfer trigger a push.
  const pending = current.reduce(
    (sum, row) => (needsTransferCheck(row, rules) ? sum + row.amountMinor : sum),
    0,
  );
  return usualSpentMinor !== null &&
    signLevel(spentMinor - pending, usualSpentMinor, rules) === "far"
    ? { today, spentMinor, usualMinor: usualSpentMinor }
    : null;
}

export function alertPayload({ today, spentMinor, usualMinor }: FarAboveAlert) {
  const date = new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "short",
    timeZone: "Asia/Jakarta",
  }).format(new Date(`${today}T00:00:00+07:00`));
  return {
    title: "Pengeluaran jauh di atas kebiasaan",
    body: `Total ${compact(spentMinor)} sampai ${date}, ${compact(spentMinor - usualMinor)} di atas kebiasaan.`,
    url: "/",
  };
}
