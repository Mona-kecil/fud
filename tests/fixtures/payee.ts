import type { PayeeData } from "../../app/nota/context";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import type { GroupId } from "../../convex/groups";
import { summarizePayee } from "../../convex/spendingRules";

export function payeeData(
  group: GroupId | null = null,
  suggestedGroup: GroupId | null = "transport",
): PayeeData {
  const rows: Doc<"transactions">[] = [
    ["old", "2024-01-01T00:00:00+07:00", 20200, "debit", "IDR"],
    ["ride", "2026-10-01T00:00:00+07:00", 10100, "debit", "IDR"],
    ["credit", "2026-10-01T17:00:00Z", 1000, "credit", "IDR"],
    ["foreign", "2026-09-03T00:00:00+07:00", 500, "debit", "USD"],
  ].map(([id, date, amountMinor, direction, currency]) => ({
    _id: String(id) as Id<"transactions">,
    _creationTime: 0,
    emailId: "fixture-email" as Id<"inboundEmails">,
    parserId: "fixture",
    counterparty: `GRAB* A-FICT${String(id).toUpperCase()}`,
    occurredAt: Date.parse(String(date)),
    amountMinor: Number(amountMinor),
    direction: direction as "debit" | "credit",
    currency: String(currency),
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
