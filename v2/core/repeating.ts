import { addDays, daysBetween, daysInMonth, localDate, shiftMonth } from "./calendar.ts";
import { categoryOf } from "./flow.ts";
import {
  Minor,
  type Cadence,
  type Category,
  type Currency,
  type Direction,
  type Dismissal,
  type LocalDate,
  type Month,
  type TimeZone,
  type Transaction,
} from "./model.ts";

export const MIN_PAYMENTS = 3;

export const AMOUNT_TOLERANCE_PERCENT = 10;

export const MISSED_PERIODS_ALLOWED = 1;

export const CADENCE_GAP_DAYS: Record<Cadence, { min: number; max: number }> = {
  week: { min: 6, max: 8 },
  month: { min: 25, max: 38 },
  quarter: { min: 84, max: 98 },
  year: { min: 355, max: 375 },
};

const cadenceOrder: ReadonlyArray<Cadence> = ["week", "month", "quarter", "year"];

export type RepeatingRow = Pick<
  Transaction,
  | "id"
  | "status"
  | "deletedAt"
  | "direction"
  | "money"
  | "payeeKey"
  | "counterparty"
  | "categoryOverrideId"
  | "occurredAt"
>;

export type RepeatingLookup = {
  readonly categories: ReadonlyMap<string, Pick<Category, "kind" | "inRepeatingPayments">>;
  readonly payeeCategories: ReadonlyMap<string, string | null>;
};

export type RepeatingSeries = {
  readonly payeeKey: string;
  readonly counterparty: string;
  readonly currency: Currency;
  readonly direction: Direction;
  readonly cadence: Cadence;
  readonly amount: Minor;
  readonly lastPaidAt: number;
  readonly lastDate: LocalDate;
  readonly nextDate: LocalDate;
  readonly lapsesAfter: LocalDate;
  readonly status: "upcoming" | "late";
  readonly rowIds: ReadonlyArray<string>;
};

const within = (low: number, high: number) => high * 100 <= low * (100 + AMOUNT_TOLERANCE_PERCENT);

const monthsPerPeriod: Record<Exclude<Cadence, "week">, number> = {
  month: 1,
  quarter: 3,
  year: 12,
};

function advance(date: LocalDate, cadence: Cadence, periods: number, anchorDay: number): LocalDate {
  if (cadence === "week") return addDays(date, 7 * periods);
  const month = shiftMonth(date.slice(0, 7) as Month, monthsPerPeriod[cadence] * periods);
  return `${month}-${String(Math.min(anchorDay, daysInMonth(month))).padStart(2, "0")}` as LocalDate;
}

function usualDay(dates: ReadonlyArray<LocalDate>): number {
  const counts = new Map<number, number>();
  for (const date of dates)
    counts.set(Number(date.slice(8)), (counts.get(Number(date.slice(8))) ?? 0) + 1);
  let usual = Number(dates.at(-1)!.slice(8));
  for (const [day, count] of counts) {
    const best = counts.get(usual)!;
    const latestSeen = dates.findLastIndex((date) => Number(date.slice(8)) === day);
    const usualSeen = dates.findLastIndex((date) => Number(date.slice(8)) === usual);
    if (count > best || (count === best && latestSeen > usualSeen)) usual = day;
  }
  return usual;
}

const lowerMedian = (values: ReadonlyArray<number>) =>
  [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)]!;

const roundedMedian = (values: ReadonlyArray<number>) => {
  const sorted = [...values].sort((a, b) => a - b);
  const high = sorted[Math.floor(sorted.length / 2)]!;
  const low = sorted[Math.floor((sorted.length - 1) / 2)]!;
  return Math.round((low + high) / 2);
};

const fitsPeriods = (gap: number, cadence: Cadence) => {
  const { min, max } = CADENCE_GAP_DAYS[cadence];
  for (let periods = 1; periods <= 1 + MISSED_PERIODS_ALLOWED; periods++) {
    if (gap >= periods * min && gap <= periods * max) return true;
  }
  return false;
};

const cadenceOfGap = (gap: number) =>
  cadenceOrder.find(
    (cadence) => gap >= CADENCE_GAP_DAYS[cadence].min && gap <= CADENCE_GAP_DAYS[cadence].max,
  );

const byTimeThenId = (a: RepeatingRow, b: RepeatingRow) =>
  a.occurredAt - b.occurredAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const byAmountThenTime = (a: RepeatingRow, b: RepeatingRow) =>
  a.money.amount - b.money.amount || byTimeThenId(a, b);

function eligible(row: RepeatingRow, lookup: RepeatingLookup, asOf: number) {
  if (row.status !== "posted" || row.deletedAt !== null) return false;
  if (row.occurredAt >= asOf || row.money.amount <= 0) return false;
  const found = categoryOf(row, lookup);
  return found === null || (found.kind !== "internal" && found.inRepeatingPayments);
}

function clusterByAmount(rows: ReadonlyArray<RepeatingRow>) {
  const clusters: RepeatingRow[][] = [];
  for (const row of [...rows].sort(byAmountThenTime)) {
    const current = clusters.at(-1);
    const previous = current?.at(-1);
    if (current && previous && within(previous.money.amount, row.money.amount)) current.push(row);
    else clusters.push([row]);
  }
  return clusters;
}

function onePerDay(rows: ReadonlyArray<RepeatingRow>, zone: TimeZone) {
  const seen = new Set<string>();
  return [...rows].sort(byTimeThenId).filter((row) => {
    const date = localDate(row.occurredAt, zone);
    if (seen.has(date)) return false;
    seen.add(date);
    return true;
  });
}

function fit(payments: ReadonlyArray<RepeatingRow>, zone: TimeZone) {
  if (payments.length < MIN_PAYMENTS) return null;
  const dates = payments.map((row) => localDate(row.occurredAt, zone));
  const gaps = dates.slice(1).map((date, index) => daysBetween(dates[index]!, date));
  const cadence = cadenceOfGap(lowerMedian(gaps));
  if (cadence === undefined) return null;
  let start = 0;
  gaps.forEach((gap, index) => {
    if (!fitsPeriods(gap, cadence)) start = index + 1;
  });
  const run = payments.slice(start);
  return run.length < MIN_PAYMENTS ? null : { cadence, run };
}

const sameSeries = (series: RepeatingSeries, dismissal: Dismissal) =>
  series.payeeKey === dismissal.payeeKey &&
  series.currency === dismissal.currency &&
  series.direction === dismissal.direction &&
  within(Math.min(series.amount, dismissal.amount), Math.max(series.amount, dismissal.amount));

export function dismissalOf(series: RepeatingSeries, endedAt: number): Dismissal {
  return {
    payeeKey: series.payeeKey,
    currency: series.currency,
    direction: series.direction,
    amount: series.amount,
    endedAt,
  };
}

export function repeatingSeries(
  rows: ReadonlyArray<RepeatingRow>,
  lookup: RepeatingLookup,
  context: { asOf: number; zone: TimeZone; dismissed: ReadonlyArray<Dismissal> },
): RepeatingSeries[] {
  const { asOf, zone, dismissed } = context;
  const today = localDate(asOf, zone);
  const groups = new Map<string, RepeatingRow[]>();
  for (const row of rows) {
    if (!eligible(row, lookup, asOf)) continue;
    const key = JSON.stringify([row.payeeKey, row.money.currency, row.direction]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const found: RepeatingSeries[] = [];
  for (const group of groups.values()) {
    for (const cluster of clusterByAmount(group)) {
      const fitted = fit(onePerDay(cluster, zone), zone);
      if (!fitted) continue;
      const { cadence, run } = fitted;
      const latest = run.at(-1)!;
      const lastDate = localDate(latest.occurredAt, zone);
      const anchorDay = usualDay(run.map((row) => localDate(row.occurredAt, zone)));
      const nextDate = advance(lastDate, cadence, 1, anchorDay);
      const lapsesAfter = advance(nextDate, cadence, MISSED_PERIODS_ALLOWED, anchorDay);
      if (today > lapsesAfter) continue;
      const series: RepeatingSeries = {
        payeeKey: latest.payeeKey,
        counterparty: latest.counterparty,
        currency: latest.money.currency,
        direction: latest.direction,
        cadence,
        amount: Minor.make(roundedMedian(run.map((row) => row.money.amount))),
        lastPaidAt: latest.occurredAt,
        lastDate,
        nextDate,
        lapsesAfter,
        status: today <= nextDate ? "upcoming" : "late",
        rowIds: run.map((row) => row.id),
      };
      const hidden = dismissed.some(
        (dismissal) =>
          dismissal.endedAt !== null &&
          sameSeries(series, dismissal) &&
          series.lastPaidAt <= dismissal.endedAt,
      );
      if (!hidden) found.push(series);
    }
  }
  return found.sort(
    (a, b) =>
      a.nextDate.localeCompare(b.nextDate) ||
      a.payeeKey.localeCompare(b.payeeKey) ||
      a.currency.localeCompare(b.currency) ||
      a.direction.localeCompare(b.direction) ||
      a.amount - b.amount,
  );
}
