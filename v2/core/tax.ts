import { taxYear } from "./calendar.ts";
import { categoryOf, countedAmount, flowOf, totals, type FlowRow, type Totals } from "./flow.ts";
import type {
  Account,
  Category,
  LocalDate,
  Minor,
  TaxKind,
  TimeZone,
  Transaction,
  YearEndBalance,
} from "./model.ts";

export type TaxRow = FlowRow & Pick<Transaction, "id">;

export type TaxBucket = { readonly totals: Totals; readonly rowIds: ReadonlyArray<string> };

export type UsedRate = {
  readonly currency: string;
  readonly date: LocalDate;
  readonly rate: string;
  readonly source: "statement" | "frankfurter" | "owner";
};

export type TaxYearSummary = {
  readonly year: number;
  readonly byTaxKind: ReadonlyArray<TaxBucket & { readonly taxKind: TaxKind }>;
  readonly noTaxKind: TaxBucket;
  readonly uncategorized: TaxBucket;
  readonly balances: ReadonlyArray<{
    readonly accountId: string;
    readonly label: string;
    readonly amount: Minor | null;
  }>;
  readonly rates: ReadonlyArray<UsedRate>;
  readonly pending: ReadonlyArray<string>;
  readonly canLock: boolean;
};

const byTimeThenId = (a: TaxRow, b: TaxRow) =>
  a.occurredAt - b.occurredAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const bucketOf = (
  rows: ReadonlyArray<TaxRow>,
  lookup: Parameters<typeof totals>[1],
): TaxBucket => ({ totals: totals(rows, lookup), rowIds: rows.map((row) => row.id) });

export function taxYearSummary(input: {
  rows: ReadonlyArray<TaxRow>;
  categories: ReadonlyMap<string, Pick<Category, "kind" | "taxKind">>;
  payeeCategories: ReadonlyMap<string, string | null>;
  accounts: ReadonlyArray<Account>;
  balances: ReadonlyArray<YearEndBalance>;
  year: number;
  zone: TimeZone;
}): TaxYearSummary {
  const { year, zone } = input;
  const lookup = { categories: input.categories, payeeCategories: input.payeeCategories };
  const inYear = input.rows
    .filter((row) => taxYear(row.occurredAt, zone) === year)
    .sort(byTimeThenId);
  const counted = inYear.filter((row) => countedAmount(row) !== null);

  const kinds = new Map<TaxKind, TaxRow[]>();
  const withoutTaxKind: TaxRow[] = [];
  const uncategorized: TaxRow[] = [];
  for (const row of counted) {
    const found = categoryOf(row, lookup);
    if (found === null) uncategorized.push(row);
    else if (found.taxKind === null) withoutTaxKind.push(row);
    else kinds.set(found.taxKind, [...(kinds.get(found.taxKind) ?? []), row]);
  }

  const rates = new Map<string, UsedRate>();
  for (const row of counted) {
    if (row.money.currency === "IDR" || row.idr === null || flowOf(row, lookup) === null) continue;
    const rate: UsedRate = {
      currency: row.money.currency,
      date: row.idr.rateDate,
      rate: row.idr.rate,
      source: row.idr.rateSource,
    };
    rates.set(JSON.stringify(rate), rate);
  }

  const pending = inYear
    .filter((row) => row.status === "pending" && row.deletedAt === null)
    .map((row) => row.id);

  return {
    year,
    byTaxKind: [...kinds]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([taxKind, rows]) => ({ taxKind, ...bucketOf(rows, lookup) })),
    noTaxKind: bucketOf(withoutTaxKind, lookup),
    uncategorized: bucketOf(uncategorized, lookup),
    balances: input.accounts.map((account) => ({
      accountId: account.id,
      label: account.label,
      amount:
        input.balances.find((entry) => entry.accountId === account.id && entry.year === year)
          ?.amount ?? null,
    })),
    rates: [...rates.values()].sort(
      (a, b) =>
        a.currency.localeCompare(b.currency) ||
        a.date.localeCompare(b.date) ||
        a.rate.localeCompare(b.rate) ||
        a.source.localeCompare(b.source),
    ),
    pending,
    canLock: pending.length === 0,
  };
}
