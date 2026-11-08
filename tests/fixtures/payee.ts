import type { PayeeData } from "../../src/lib/record-types";
import type { Transaction } from "../../domain/model";
import type { GroupId } from "../../domain/groups";
import { summarizePayee } from "../../domain/spendingRules";

export function payeeData(
  group: GroupId | null = null,
  suggestedGroup: GroupId | null = "transport",
): PayeeData {
  const input: [string, string, number, "debit" | "credit", string][] = [
    ["old", "2024-01-01T00:00:00+07:00", 20200, "debit", "IDR"],
    ["ride", "2026-10-01T00:00:00+07:00", 10100, "debit", "IDR"],
    ["credit", "2026-10-01T17:00:00Z", 1000, "credit", "IDR"],
    ["foreign", "2026-09-03T00:00:00+07:00", 500, "debit", "USD"],
  ];
  const rows: Transaction[] = input.map(([id, date, amountMinor, direction, currency]) => ({
    _id: id,
    _creationTime: 0,
    emailId: "fixture-email",
    parserId: "fixture",
    counterparty: `GRAB* A-FICT${String(id).toUpperCase()}`,
    occurredAt: Date.parse(date),
    amountMinor,
    direction,
    currency,
  }));
  const summary = summarizePayee(rows, group, "2026-10-09");
  return {
    ...summary,
    name: "GRAB",
    counterparty: "GRAB* A-FICTRIDE",
    suggestedGroup: group === null ? suggestedGroup : null,
    transactions: summary.transactions.map((transaction) => ({
      ...transaction,
      ...(transaction._id === "ride"
        ? { trip: { kind: "ride" as const, from: "Lantern Gate", to: "Maple Court" } }
        : {}),
    })),
  };
}
