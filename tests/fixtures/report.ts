import { buildPeriodReport } from "../../domain/export";
import type { GroupId } from "../../domain/groups";
import type { Transaction } from "../../domain/model";
import { payeeKey } from "../../domain/payee";

const merchants: [string, GroupId | null, number][] = [
  ["Kopi Kenangan", "food", 4_500_000],
  ["Indomaret Kemang", "groceries", 13_240_000],
  ["Gojek", "transport", 3_200_000],
  ["Tokopedia", "shopping", 89_900_000],
  ["東京ラーメン", "food", 12_500_000],
  ["Café Ñ", "food", 7_800_000],
  ["Netflix", "subscriptions", 18_600_000],
  ["Warung Bu Siti", null, 2_500_000],
];

export function fixtureReport(rows = 70, period: "weekly" | "monthly" = "monthly") {
  const transactions: Transaction[] = [];
  for (let i = 0; i < rows; i++) {
    const [name, , amount] = merchants[i % merchants.length];
    const day = String(1 + (i % 14)).padStart(2, "0");
    transactions.push({
      _id: `tx-${String(i).padStart(3, "0")}`,
      _creationTime: 0,
      emailId: null,
      parserId: "ingest:voice",
      amountMinor: amount + i * 100,
      currency: "IDR",
      direction: i % 17 === 5 ? "credit" : "debit",
      counterparty: name,
      occurredAt: Date.parse(`2026-09-${day}T12:00:00+07:00`),
    });
  }
  transactions.push({
    _id: "tx-usd",
    _creationTime: 0,
    emailId: null,
    parserId: "apple",
    amountMinor: 1_099,
    currency: "USD",
    direction: "debit",
    counterparty: "Apple",
    occurredAt: Date.parse("2026-09-09T12:00:00+07:00"),
  });
  const payees = new Map<string, GroupId>(
    merchants.flatMap(([name, group]) => (group ? [[payeeKey(name), group] as const] : [])),
  );
  return buildPeriodReport(transactions, payees, {
    period,
    anchorDate: "2026-09-10",
    today: "2026-10-01",
  });
}
