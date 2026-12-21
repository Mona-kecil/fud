import { kindOf, type CategoryLookup, type FlowRow } from "./flow.ts";
import type { Settings, Transaction } from "./model.ts";

export type TransferQuestion = "toOwnAccount" | "fromOwnAccount";

type TransferRow = FlowRow & Pick<Transaction, "id" | "bankTransfer">;

export function transferQuestion(
  row: TransferRow,
  lookup: CategoryLookup,
  settings: Pick<Settings, "transferCheckMinIdr">,
): TransferQuestion | null {
  const qualifies =
    row.bankTransfer &&
    row.status === "posted" &&
    row.deletedAt === null &&
    row.money.currency === "IDR" &&
    row.money.amount >= settings.transferCheckMinIdr &&
    kindOf(row, lookup) === null;
  if (!qualifies) return null;
  return row.direction === "out" ? "toOwnAccount" : "fromOwnAccount";
}

export function transferChecks<Row extends TransferRow>(
  rows: ReadonlyArray<Row>,
  lookup: CategoryLookup,
  settings: Pick<Settings, "transferCheckMinIdr">,
): { count: number; first: { row: Row; question: TransferQuestion } | null } {
  let count = 0;
  let first: { row: Row; question: TransferQuestion } | null = null;
  for (const row of rows) {
    const question = transferQuestion(row, lookup, settings);
    if (question === null) continue;
    count += 1;
    const later =
      first === null ||
      row.occurredAt > first.row.occurredAt ||
      (row.occurredAt === first.row.occurredAt && row.id > first.row.id);
    if (later) first = { row, question };
  }
  return { count, first };
}
