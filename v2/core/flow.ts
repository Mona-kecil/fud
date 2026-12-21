import { localDate, localMonth } from "./calendar.ts";
import type {
  Category,
  CategoryKind,
  Direction,
  LocalDate,
  Month,
  TimeZone,
  Transaction,
} from "./model.ts";

export type FlowClass =
  "spent" | "refund" | "income" | "incomeReversal" | "internal" | "uncategorized";

export function classify(direction: Direction, kind: CategoryKind | null): FlowClass {
  if (kind === null) return "uncategorized";
  if (kind === "internal") return "internal";
  if (kind === "spending") return direction === "out" ? "spent" : "refund";
  return direction === "in" ? "income" : "incomeReversal";
}

export type FlowRow = Pick<
  Transaction,
  | "status"
  | "deletedAt"
  | "direction"
  | "money"
  | "idr"
  | "payeeKey"
  | "categoryOverrideId"
  | "occurredAt"
>;

export type CategoryLookup = {
  readonly categories: ReadonlyMap<string, Pick<Category, "kind">>;
  readonly payeeCategories: ReadonlyMap<string, string | null>;
};

export function categoryOf<Entry>(
  row: Pick<FlowRow, "categoryOverrideId" | "payeeKey">,
  lookup: {
    readonly categories: ReadonlyMap<string, Entry>;
    readonly payeeCategories: ReadonlyMap<string, string | null>;
  },
): Entry | null {
  const id = row.categoryOverrideId ?? lookup.payeeCategories.get(row.payeeKey) ?? null;
  return id === null ? null : (lookup.categories.get(id) ?? null);
}

export const kindOf = (
  row: Pick<FlowRow, "categoryOverrideId" | "payeeKey">,
  lookup: CategoryLookup,
): CategoryKind | null => categoryOf(row, lookup)?.kind ?? null;

export function countedAmount(
  row: Pick<FlowRow, "status" | "deletedAt" | "money" | "idr">,
): number | null {
  if (row.status !== "posted" || row.deletedAt !== null) return null;
  if (row.money.currency === "IDR") return row.money.amount;
  return row.idr?.amount ?? null;
}

export function flowOf(
  row: FlowRow,
  lookup: CategoryLookup,
): { class: FlowClass; amount: number } | null {
  const amount = countedAmount(row);
  return amount === null ? null : { class: classify(row.direction, kindOf(row, lookup)), amount };
}

export type Totals = {
  spent: number;
  refunds: number;
  income: number;
  incomeReversals: number;
  internal: number;
  net: number;
  uncategorized: { count: number; out: number; in: number };
};

export const emptyTotals = (): Totals => ({
  spent: 0,
  refunds: 0,
  income: 0,
  incomeReversals: 0,
  internal: 0,
  net: 0,
  uncategorized: { count: 0, out: 0, in: 0 },
});

export function mergeTotals(list: ReadonlyArray<Totals>): Totals {
  const merged = emptyTotals();
  for (const entry of list) {
    merged.spent += entry.spent;
    merged.refunds += entry.refunds;
    merged.income += entry.income;
    merged.incomeReversals += entry.incomeReversals;
    merged.internal += entry.internal;
    merged.net += entry.net;
    merged.uncategorized.count += entry.uncategorized.count;
    merged.uncategorized.out += entry.uncategorized.out;
    merged.uncategorized.in += entry.uncategorized.in;
  }
  return merged;
}

export const netSpent = (totals: Pick<Totals, "spent" | "refunds">) =>
  totals.spent - totals.refunds;

function add(totals: Totals, flow: { class: FlowClass; amount: number }, direction: Direction) {
  const { amount } = flow;
  switch (flow.class) {
    case "spent":
      totals.spent += amount;
      totals.net -= amount;
      break;
    case "refund":
      totals.refunds += amount;
      totals.net += amount;
      break;
    case "income":
      totals.income += amount;
      totals.net += amount;
      break;
    case "incomeReversal":
      totals.incomeReversals += amount;
      totals.net -= amount;
      break;
    case "internal":
      totals.internal += amount;
      break;
    case "uncategorized":
      totals.uncategorized.count += 1;
      totals.uncategorized[direction] += amount;
      break;
  }
}

function groupTotals<Key>(
  rows: ReadonlyArray<FlowRow>,
  lookup: CategoryLookup,
  keyOf: (row: FlowRow) => Key,
) {
  const groups = new Map<Key, Totals>();
  for (const row of rows) {
    const flow = flowOf(row, lookup);
    if (!flow) continue;
    const key = keyOf(row);
    const group = groups.get(key) ?? emptyTotals();
    add(group, flow, row.direction);
    groups.set(key, group);
  }
  return groups;
}

export function totals(rows: ReadonlyArray<FlowRow>, lookup: CategoryLookup): Totals {
  return groupTotals(rows, lookup, () => 0).get(0) ?? emptyTotals();
}

export const totalsByDate = (
  rows: ReadonlyArray<FlowRow>,
  lookup: CategoryLookup,
  zone: TimeZone,
) => groupTotals<LocalDate>(rows, lookup, (row) => localDate(row.occurredAt, zone));

export const totalsByMonth = (
  rows: ReadonlyArray<FlowRow>,
  lookup: CategoryLookup,
  zone: TimeZone,
) => groupTotals<Month>(rows, lookup, (row) => localMonth(row.occurredAt, zone));
