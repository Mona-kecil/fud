// The semantic layer behind Tanya Fud. A model writes a Query spec; this file turns it into
// SQL over the Owner's transactions. Rules the translator keeps:
//   * The Owner is an argument of runQuery(), bound once. No spec field can name an Owner.
//   * Every identifier in SQL comes from the whitelists below. Every filter value is bound.
//   * Spent follows domain/spendingRules: IDR only, My accounts never count, incoming money
//     is its own measure, refunds subtract.
//   * Categories are the ones the app shows: saved assignments plus confident automatic guesses.
//   * Calendar days, weeks and months use Asia/Jakarta. The current month stops today.
import type { D1Database } from "@cloudflare/workers-types";
import { groupLabel, categoryLabel } from "../app/groupLabel";
import type { Failure } from "../domain/calc";
import { createGroupSuggester, type CategoryHints } from "../domain/groupSuggestion";
import { groups, type GroupId } from "../domain/groups";
import { payeeKey } from "../domain/payee";
import { readCategories } from "./category-book";

export const MEASURES = ["spent", "count", "avg_spent", "incoming", "median"] as const;
export const DIMENSIONS = [
  "day",
  "weekday",
  "week",
  "month",
  "hour",
  "merchant",
  "category",
  "transaction",
] as const;
const DIRECTIONS = ["debit", "credit", "incoming"] as const;
const COMPARES = ["previous_period", "previous_period_to_date"] as const;
type Measure = (typeof MEASURES)[number];
type Dimension = (typeof DIMENSIONS)[number];
type Direction = (typeof DIRECTIONS)[number];
type Compare = (typeof COMPARES)[number];

type Cell = string | number | null;
export type QueryResult = {
  period: { from: string; to: string; days: number; partial: boolean };
  compared?: { from: string; to: string; days: number };
  rows: Record<string, Cell>[];
  total?: Record<string, Cell>;
  truncated: boolean;
  note?: string;
};

/** id to Indonesian label. My accounts is not spending, so a query cannot name it. */
const CATEGORIES = Object.fromEntries(groups.map(({ id }) => [id, groupLabel(id)])) as Record<
  GroupId,
  string
>;
export const UNGROUPED = categoryLabel(null);
const WEEKDAYS = ["Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu"];

const TIME_DIMENSIONS = new Set<Dimension>(["day", "weekday", "week", "month", "hour"]);
const JAKARTA_OFFSET_SEC = 25200;
const DIRECTION_WHERE: Record<Direction, string> = {
  debit: "t.incoming = 0 AND t.direction = 'debit'",
  credit: "t.incoming = 0 AND t.direction = 'credit'",
  incoming: "t.incoming = 1",
};

type Param = string | number;
type Statement = { sql: string; params: Param[] };
type Raw = Record<string, number | string | null>;
type Interval = { from: number; to: number };
export type CategoryResolver = (payeeKey: string) => GroupId | null;

const WINDOW_SCAN_SQL =
  "SELECT t.payeeKey AS payee_key, t.occurredAt AS occurred_at, t.direction AS direction, t.incoming AS incoming, t.amountMinor AS amount_minor FROM transactions t WHERE t.userId = ? AND t.occurredAt >= ? AND t.occurredAt < ? AND t.currency = 'IDR'";

function normalizeIntervals(intervals: readonly Interval[]): Interval[] {
  const sorted = intervals
    .filter((i) => i.from < i.to)
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: Interval[] = [];
  for (const cur of sorted) {
    const prev = merged.at(-1);
    if (prev && cur.from <= prev.to) prev.to = Math.max(prev.to, cur.to);
    else merged.push({ from: cur.from, to: cur.to });
  }
  return merged;
}

function subtractIntervals(target: Interval, covered: readonly Interval[]): Interval[] {
  if (target.from >= target.to) return [];
  let cursor = target.from;
  const gaps: Interval[] = [];
  for (const c of covered) {
    if (c.to <= cursor) continue;
    if (c.from >= target.to) break;
    if (c.from > cursor) gaps.push({ from: cursor, to: c.from });
    cursor = Math.max(cursor, c.to);
    if (cursor >= target.to) break;
  }
  if (cursor < target.to) gaps.push({ from: cursor, to: target.to });
  return gaps;
}

export type QuerySession = {
  readonly owner: string;
  resolver: (full: boolean) => Promise<CategoryResolver>;
  invalidateCategories: () => void;
  readWindow: (from: number, to: number) => Promise<Raw[]>;
  readWindows: (windows: readonly Interval[]) => Promise<Raw[][]>;
};

/** Request-local read cache for one verified Owner. Never store across requests. */
export function createQuerySession(db: D1Database, owner: string): QuerySession {
  let categoriesPromise: Promise<CategoryResolver> | undefined;
  let ownPromise: Promise<CategoryResolver> | undefined;
  let covered: Interval[] = [];
  const rows: Raw[] = [];
  let pending: Promise<void> = Promise.resolve();

  const loadFull = (): Promise<CategoryResolver> => {
    if (!categoriesPromise) {
      const next = loadCategoryResolver(db, owner).catch((err) => {
        if (categoriesPromise === next) categoriesPromise = undefined;
        throw err;
      });
      categoriesPromise = next;
    }
    return categoriesPromise;
  };

  const loadOwn = (): Promise<CategoryResolver> => {
    if (!ownPromise) {
      const next = loadOwnResolver(db, owner).catch((err) => {
        if (ownPromise === next) ownPromise = undefined;
        throw err;
      });
      ownPromise = next;
    }
    return ownPromise;
  };

  const resolver = (full: boolean): Promise<CategoryResolver> => {
    if (full) return loadFull();
    if (categoriesPromise) return categoriesPromise;
    return loadOwn();
  };

  async function ensureCovered(windows: readonly Interval[]): Promise<void> {
    const work = pending.then(async () => {
      const gaps = normalizeIntervals(windows.flatMap((w) => subtractIntervals(w, covered)));
      if (gaps.length === 0) return;
      const batches = await db.batch<Raw>(
        gaps.map((g) => db.prepare(WINDOW_SCAN_SQL).bind(owner, g.from, g.to)),
      );
      for (const { results } of batches) rows.push(...results);
      covered = normalizeIntervals([...covered, ...gaps]);
    });
    pending = work.catch(() => {});
    return work;
  }

  async function readWindows(windows: readonly Interval[]): Promise<Raw[][]> {
    await ensureCovered(windows);
    return windows.map((w) =>
      rows.filter((r) => {
        const t = Number(r.occurred_at);
        return t >= w.from && t < w.to;
      }),
    );
  }

  async function readWindow(from: number, to: number): Promise<Raw[]> {
    const [matched] = await readWindows([{ from, to }]);
    return matched;
  }

  return {
    owner,
    resolver,
    invalidateCategories: () => {
      categoriesPromise = undefined;
      ownPromise = undefined;
    },
    readWindow,
    readWindows,
  };
}

async function loadOwnResolver(db: D1Database, owner: string): Promise<CategoryResolver> {
  const { results } = await db
    .prepare(`SELECT name FROM payees WHERE userId = ? AND "group" = 'own'`)
    .bind(owner)
    .all<{ name: string }>();
  const own = new Set(results.map((r) => r.name));
  return (key) => (own.has(key) ? "own" : null);
}

export async function loadCategoryResolver(
  db: D1Database,
  owner: string,
): Promise<CategoryResolver> {
  const book = await readCategories(db, owner);
  return createCategoryResolver(book.payees, book.hints);
}

function createCategoryResolver(
  payees: ReadonlyMap<string, GroupId>,
  hints: CategoryHints,
): CategoryResolver {
  const cache = new Map<string, GroupId | null>();
  let suggest: ReturnType<typeof createGroupSuggester> | undefined;
  return (key) => {
    const assigned = payees.get(key);
    if (assigned !== undefined) return assigned;
    if (!key) return null;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    suggest ??= createGroupSuggester(payees, hints);
    const decision = suggest(key);
    const group = decision?.automatic ? decision.group : null;
    cache.set(key, group);
    return group;
  };
}

/** The only place that binds the Owner ahead of a statement's own parameters. */
const scopedParams = (statement: Statement, owner: string): Param[] => [owner, ...statement.params];

class BadQuery extends Error {}
const bad = (message: string): never => {
  throw new BadQuery(message);
};

// ---- Dates (Jakarta calendar dates as YYYY-MM-DD strings) -----------------------------------

const DAY_MS = 86400000;
const parse = (s: string) => Date.parse(s + "T00:00:00Z");
const fmt = (t: number) => new Date(t).toISOString().slice(0, 10);
const addDays = (s: string, n: number) => fmt(parse(s) + n * DAY_MS);
const monthOf = (s: string) => s.slice(0, 7);
const firstOf = (month: string) => month + "-01";
const shiftMonth = (month: string, n: number) => {
  const d = new Date(parse(firstOf(month)));
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};
const lastOf = (month: string) => addDays(firstOf(shiftMonth(month, 1)), -1);
const dayCount = (a: string, b: string) => (parse(b) - parse(a)) / DAY_MS + 1;
const mondayOf = (s: string) => addDays(s, -((new Date(parse(s)).getUTCDay() + 6) % 7));
const realDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && fmt(parse(s)) === s;
const clampMonthDay = (month: string, dom: number) =>
  addDays(firstOf(month), Math.min(dom, Number(lastOf(month).slice(8))) - 1);
const startMs = (date: string) => Date.parse(date + "T00:00:00+07:00");

type Window = { from: string; to: string };
type Resolved = Window & { partial: boolean; previous: (c: Compare) => Window };

export function resolvePeriod(period: unknown, today: string): Resolved {
  if (typeof period !== "string")
    return bad('filter.period is required, a string such as "2026-10", "today" or "last_7_days".');
  const p = period.trim().toLowerCase();
  const len = (w: Window) => dayCount(w.from, w.to);
  const rolling = (w: Window): Resolved => ({
    ...w,
    partial: w.to >= today,
    previous: () => ({ from: addDays(w.from, -len(w)), to: addDays(w.from, -1) }),
  });
  let m: RegExpMatchArray | null;
  if (p === "today") return rolling({ from: today, to: today });
  if (p === "yesterday") return rolling({ from: addDays(today, -1), to: addDays(today, -1) });
  if (p === "this_week") {
    const from = mondayOf(today);
    const off = dayCount(from, today) - 1;
    return {
      from,
      to: today,
      partial: true,
      previous: (c) => ({
        from: addDays(from, -7),
        to: c === "previous_period" ? addDays(from, -1) : addDays(from, -7 + off),
      }),
    };
  }
  if ((m = p.match(/^last_(\d{1,4})_days$/))) {
    const n = Number(m[1]);
    if (n < 1 || n > 1100) return bad("last_N_days needs N from 1 to 1100.");
    return rolling({ from: addDays(today, -(n - 1)), to: today });
  }
  if ((m = p.match(/^last_(\d{1,2})_months$/))) {
    const n = Number(m[1]);
    if (n < 1 || n > 36)
      return bad(
        "last_N_months needs N from 1 to 36. It counts N calendar months ending with the current month, which stops today.",
      );
    const cur = monthOf(today);
    return {
      from: firstOf(shiftMonth(cur, -(n - 1))),
      to: today,
      partial: true,
      previous: (c) => {
        const pm = shiftMonth(cur, -n);
        return {
          from: firstOf(shiftMonth(cur, -(2 * n - 1))),
          to: c === "previous_period" ? lastOf(pm) : clampMonthDay(pm, Number(today.slice(8))),
        };
      },
    };
  }
  if (/^\d{4}-\d{2}$/.test(p)) {
    const month = p;
    if (!(Number(p.slice(5)) >= 1 && Number(p.slice(5)) <= 12))
      return bad(`"${p}" is not a month.`);
    if (month > monthOf(today)) return bad(`Month ${month} is in the future. Today is ${today}.`);
    const end = lastOf(month);
    const to = end > today ? today : end;
    const dom = Number(to.slice(8));
    return {
      from: firstOf(month),
      to,
      partial: end > today,
      previous: (c) => {
        const pm = shiftMonth(month, -1);
        return {
          from: firstOf(pm),
          to: c === "previous_period" ? lastOf(pm) : clampMonthDay(pm, dom),
        };
      },
    };
  }
  if ((m = p.match(/^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/))) {
    if (!realDate(m[1]) || !realDate(m[2])) return bad(`"${p}" has an invalid date.`);
    if (m[1] > m[2]) return bad("The range start is after its end.");
    if (m[1] > today) return bad(`Range starts after today (${today}).`);
    const w = { from: m[1], to: m[2] > today ? today : m[2] };
    // A range that starts on the 1st and stays inside one month reads as month-to-date, so it compares with the previous month.
    if (w.from.endsWith("-01") && monthOf(w.from) === monthOf(w.to)) {
      const month = monthOf(w.from);
      const dom = Number(w.to.slice(8));
      const reachesEnd = w.to === lastOf(month) || w.to === today;
      return {
        ...w,
        partial: w.to >= today,
        previous: (c) => {
          const pm = shiftMonth(month, -1);
          if (c === "previous_period_to_date")
            return { from: firstOf(pm), to: clampMonthDay(pm, dom) };
          return reachesEnd
            ? { from: firstOf(pm), to: lastOf(pm) }
            : { from: addDays(w.from, -len(w)), to: addDays(w.from, -1) };
        },
      };
    }
    return rolling(w);
  }
  return bad(
    `Unknown period "${period}". Use "YYYY-MM", "YYYY-MM-DD..YYYY-MM-DD", today, yesterday, this_week, last_N_days or last_N_months.`,
  );
}

// ---- Validation ----------------------------------------------------------------------------

function strictKeys(o: object, allowed: string[], where: string) {
  for (const k of Object.keys(o))
    if (!allowed.includes(k))
      bad(`Unknown field "${k}" in ${where}. Allowed: ${allowed.join(", ")}.`);
}
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const categoryChoices = Object.entries(CATEGORIES)
  .filter(([id]) => id !== "own")
  .map(([, label]) => label);

/** One label or id to a GroupId, or null for a name that is not a category. */
export function categoryId(value: string): GroupId | null {
  const k = value.trim().toLowerCase();
  const hit = Object.entries(CATEGORIES).find(
    ([id, label]) => id === k || label.toLowerCase() === k,
  );
  return hit && hit[0] !== "own" ? (hit[0] as GroupId) : null;
}

function resolveCategories(value: unknown): { ids: GroupId[]; ungrouped: boolean } {
  const list = Array.isArray(value) ? value : [value];
  if (list.length === 0 || list.length > 19) bad("category needs 1 to 19 values.");
  const ids: GroupId[] = [];
  let ungrouped = false;
  for (const v of list) {
    if (typeof v !== "string") return bad("category values must be strings.");
    if (v.trim().toLowerCase() === UNGROUPED.toLowerCase()) {
      ungrouped = true;
      continue;
    }
    if (v.trim().toLowerCase() === CATEGORIES.own.toLowerCase() || v.trim().toLowerCase() === "own")
      bad('"Rekening sendiri" moves money between your own accounts. It is never spending.');
    const id = categoryId(v);
    if (!id)
      return bad(
        `Unknown category "${v}". Use one of: ${categoryChoices.join(", ")}, ${UNGROUPED}.`,
      );
    ids.push(id);
  }
  return { ids, ungrouped };
}

type Parsed = {
  measures: Measure[];
  dimensions: Dimension[];
  period: Resolved;
  merchant?: string;
  category?: { ids: GroupId[]; ungrouped: boolean };
  direction?: Direction;
  compare?: Compare;
  minMinor?: number;
  maxMinor?: number; // amount bounds in minor units, bound as parameters
  orderBy?: { by: string; dir: "asc" | "desc" };
  limit: number;
};

function rupiahBound(v: unknown, name: string): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 1e12)
    return bad(`${name} must be a whole number of rupiah from 0 to 1000000000000.`);
  return v * 100;
}

// median never appears as a row column: it is one number over all groups, so it lives in `total`.
const columns = (ms: Measure[], ds: Dimension[], compare?: Compare) => [
  ...ds,
  ...ms
    .filter((m) => m !== "median")
    .flatMap((m) => (compare ? [m, `${m}_previous`, `${m}_delta`, `${m}_delta_pct`] : [m])),
];

function validate(raw: unknown, today: string): Parsed {
  if (!isObj(raw)) return bad("query must be an object.");
  strictKeys(raw, ["measures", "dimensions", "filter", "compare", "orderBy", "limit"], "query");
  const measures = raw.measures;
  if (!Array.isArray(measures) || measures.length < 1 || measures.length > 4)
    return bad(`measures must be an array of 1 to 4 of: ${MEASURES.join(", ")}.`);
  for (const m of measures)
    if (!(MEASURES as readonly unknown[]).includes(m))
      bad(`Unknown measure ${JSON.stringify(m)}. Use: ${MEASURES.join(", ")}.`);
  if (new Set(measures).size !== measures.length) bad("measures has a repeat.");
  const dimensions = raw.dimensions ?? [];
  if (!Array.isArray(dimensions) || dimensions.length > 2)
    return bad(`dimensions must be an array of at most 2 of: ${DIMENSIONS.join(", ")}.`);
  for (const d of dimensions)
    if (!(DIMENSIONS as readonly unknown[]).includes(d))
      bad(`Unknown dimension ${JSON.stringify(d)}. Use: ${DIMENSIONS.join(", ")}.`);
  if (new Set(dimensions).size !== dimensions.length) bad("dimensions has a repeat.");
  if (dimensions.includes("transaction") && dimensions.length > 1)
    bad(
      'dimension "transaction" lists single transactions and cannot be combined with another dimension.',
    );
  if (measures.includes("median")) {
    if (dimensions.length === 0 || dimensions.includes("transaction"))
      bad(
        'measure "median" needs a dimension such as day, week, month, hour, merchant or category (not transaction). It is the median of the per-group Spent.',
      );
    if (raw.compare !== undefined) bad('measure "median" cannot be used with compare.');
  }
  if (!isObj(raw.filter)) return bad("filter is required and needs a period.");
  strictKeys(
    raw.filter,
    ["period", "merchant", "category", "direction", "min_amount", "max_amount"],
    "filter",
  );
  const f = raw.filter;
  const minMinor = rupiahBound(f.min_amount, "min_amount");
  const maxMinor = rupiahBound(f.max_amount, "max_amount");
  if (minMinor !== undefined && maxMinor !== undefined && minMinor > maxMinor)
    bad("min_amount is above max_amount.");
  const period = resolvePeriod(f.period, today);
  let merchant: string | undefined;
  if (f.merchant !== undefined) {
    if (typeof f.merchant !== "string" || f.merchant.trim() === "" || f.merchant.length > 80)
      return bad("merchant must be a non-empty string of at most 80 characters.");
    merchant = payeeKey(f.merchant);
  }
  const category = f.category === undefined ? undefined : resolveCategories(f.category);
  if (f.direction !== undefined && !(DIRECTIONS as readonly unknown[]).includes(f.direction))
    bad(`direction must be one of: ${DIRECTIONS.join(", ")}. Omit it for Spent.`);
  let compare: Compare | undefined;
  if (raw.compare !== undefined) {
    if (!(COMPARES as readonly unknown[]).includes(raw.compare))
      return bad(`compare must be one of: ${COMPARES.join(", ")}.`);
    compare = raw.compare as Compare;
    for (const d of dimensions as Dimension[])
      if (!["merchant", "category", "weekday"].includes(d))
        bad(
          `compare works only with dimensions merchant, category or weekday. Query each period separately for ${d}.`,
        );
  }
  let limit = 50;
  if (raw.limit !== undefined) {
    if (
      typeof raw.limit !== "number" ||
      !Number.isInteger(raw.limit) ||
      raw.limit < 1 ||
      raw.limit > 200
    )
      return bad("limit must be an integer from 1 to 200.");
    limit = raw.limit;
  }
  let orderBy: Parsed["orderBy"];
  if (raw.orderBy !== undefined) {
    if (!isObj(raw.orderBy)) return bad("orderBy must be { by, dir }.");
    strictKeys(raw.orderBy, ["by", "dir"], "orderBy");
    const listing = dimensions.includes("transaction");
    const cols = listing
      ? ["date", "amount"]
      : columns(measures as Measure[], dimensions as Dimension[], compare);
    if (typeof raw.orderBy.by !== "string" || !cols.includes(raw.orderBy.by))
      return bad(
        listing
          ? `With dimension "transaction", orderBy.by must be date or amount.`
          : `orderBy.by must be one of the result columns: ${cols.join(", ")}.`,
      );
    if (raw.orderBy.dir !== undefined && raw.orderBy.dir !== "asc" && raw.orderBy.dir !== "desc")
      return bad('orderBy.dir must be "asc" or "desc".');
    orderBy = { by: raw.orderBy.by, dir: (raw.orderBy.dir as "asc" | "desc") ?? "desc" };
  }
  return {
    measures: measures as Measure[],
    dimensions: dimensions as Dimension[],
    period,
    merchant,
    category,
    direction: f.direction as Direction | undefined,
    compare,
    minMinor,
    maxMinor,
    orderBy,
    limit,
  };
}

// ---- Statements ----------------------------------------------------------------------------

const shownMeasures = (p: Parsed) =>
  p.measures.filter((m): m is Exclude<Measure, "median"> => m !== "median");
const wantsMedian = (p: Parsed) => p.measures.includes("median");

// The window and filters shared by aggregation and the transaction listing.
// Categories are resolved and filtered in TypeScript after SQL runs so SQLite does not join a JSON table.
function buildWhere(p: Parsed, w: Window): { where: string[]; params: Param[] } {
  const params: Param[] = [startMs(w.from), startMs(addDays(w.to, 1))];
  const where = ["t.userId = ?", "t.occurredAt >= ?", "t.occurredAt < ?", "t.currency = 'IDR'"];
  if (p.direction) where.push(`(${DIRECTION_WHERE[p.direction]})`);
  if (p.merchant !== undefined) {
    where.push("instr(t.payeeKey, ?) > 0");
    params.push(p.merchant);
  }
  if (p.minMinor !== undefined) {
    where.push("t.amountMinor >= ?");
    params.push(p.minMinor);
  }
  if (p.maxMinor !== undefined) {
    where.push("t.amountMinor <= ?");
    params.push(p.maxMinor);
  }
  return { where, params };
}

// Single raw scan shared by aggregation and the transaction listing.
// Grouping, sorting, and category filtering run in TypeScript so SQLite avoids temp B-tree scans that double D1 rows_read.
function scan(p: Parsed, w: Window): Statement {
  const { where, params } = buildWhere(p, w);
  return {
    sql: `SELECT t.payeeKey AS payee_key, t.occurredAt AS occurred_at, t.direction AS direction, t.incoming AS incoming, t.amountMinor AS amount_minor FROM transactions t WHERE ${where.join(" AND ")}`,
    params,
  };
}

const windowInterval = (w: Window): Interval => ({
  from: startMs(w.from),
  to: startMs(addDays(w.to, 1)),
});

function matchesDirection(direction: Direction, r: Raw): boolean {
  switch (direction) {
    case "debit":
      return Number(r.incoming) === 0 && String(r.direction) === "debit";
    case "credit":
      return Number(r.incoming) === 0 && String(r.direction) === "credit";
    case "incoming":
      return Number(r.incoming) === 1;
    default: {
      const _exhaustive: never = direction;
      return _exhaustive;
    }
  }
}

function matchesFilter(p: Parsed, r: Raw): boolean {
  if (p.direction && !matchesDirection(p.direction, r)) return false;
  if (p.merchant !== undefined && !String(r.payee_key).includes(p.merchant)) return false;
  if (p.minMinor !== undefined && Number(r.amount_minor) < p.minMinor) return false;
  if (p.maxMinor !== undefined && Number(r.amount_minor) > p.maxMinor) return false;
  return true;
}

// Matches SQLite's occurredAt/1000 + 25200 integer division for Asia/Jakarta wall time.
function jakartaTime(occurredAt: number) {
  const d = new Date((Math.trunc(occurredAt / 1000) + JAKARTA_OFFSET_SEC) * 1000);
  const iso = d.toISOString();
  const day = iso.slice(0, 10);
  return {
    day,
    time: iso.slice(11, 16),
    month: day.slice(0, 7),
    hour: d.getUTCHours(),
    weekday: (d.getUTCDay() + 6) % 7, // Monday = 0
  };
}

function dimValue(
  d: Dimension,
  grp: GroupId | null,
  payee: string,
  jt: ReturnType<typeof jakartaTime> | undefined,
): string | number {
  switch (d) {
    case "category":
      return grp ?? "";
    case "merchant":
      return payee;
    case "day":
      return jt ? jt.day : "";
    case "weekday":
      return jt ? jt.weekday : 0;
    case "week":
      return jt ? mondayOf(jt.day) : "";
    case "month":
      return jt ? jt.month : "";
    case "hour":
      return jt ? jt.hour : 0;
    case "transaction":
      return "";
  }
}

// ---- Results -------------------------------------------------------------------------------

type Acc = {
  n_rows: number;
  spent_minor: number;
  nat_count: number;
  nat_minor: number;
  incoming_minor: number;
  med_k: number;
};
const emptyAcc = (): Acc => ({
  n_rows: 0,
  spent_minor: 0,
  nat_count: 0,
  nat_minor: 0,
  incoming_minor: 0,
  med_k: 0,
});
const addRow = (
  dst: Acc,
  incoming: number,
  direction: string,
  amountMinor: number,
  isNat: boolean,
  medK: number,
) => {
  dst.n_rows += 1;
  if (incoming === 0) dst.spent_minor += direction === "debit" ? amountMinor : -amountMinor;
  if (isNat) {
    dst.nat_count += 1;
    dst.nat_minor += amountMinor;
  }
  if (incoming === 1) dst.incoming_minor += amountMinor;
  dst.med_k += medK;
};
const isNaturalRow = (
  directionFilter: Direction | undefined,
  incoming: number,
  direction: string,
) =>
  directionFilter === "incoming"
    ? incoming === 1
    : directionFilter === "credit"
      ? incoming === 0 && direction === "credit"
      : incoming === 0 && direction === "debit";
function matchesCategory(grp: GroupId | null, category: Parsed["category"]): boolean {
  if (grp === "own") return false;
  if (!category) return true;
  return grp === null ? category.ungrouped : category.ids.includes(grp);
}
function measureValue(m: Exclude<Measure, "median">, acc: Acc): number | null {
  switch (m) {
    case "spent":
      return Math.round(acc.spent_minor / 100);
    case "count":
      return acc.nat_count;
    case "avg_spent":
      return acc.nat_count === 0 ? null : Math.round(acc.nat_minor / 100 / acc.nat_count);
    case "incoming":
      return Math.round(acc.incoming_minor / 100);
  }
}

const label = (d: Dimension, v: unknown): Cell => {
  if (v === undefined) return "";
  if (d === "weekday") return WEEKDAYS[Number(v)];
  if (d === "hour") return Number(v);
  if (d === "category") return v === "" ? UNGROUPED : (CATEGORIES[v as GroupId] ?? String(v));
  return String(v);
};
const medianOf = (xs: number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return (s[Math.floor(s.length / 2)] + s[Math.floor((s.length - 1) / 2)]) / 2;
};

type Plan = {
  statements: Statement[];
  windows: Interval[];
  needsCategories: boolean;
  filterRow: (row: Raw) => boolean;
  finish: (results: Raw[][], categoryOf: CategoryResolver) => QueryResult;
};

/** Validates a spec and lays out the statements to run. Pure: it touches no database. */
export function planQuery(raw: unknown, today: string): Plan | Failure {
  try {
    const p = validate(raw, today);
    const needsCategories =
      p.dimensions.includes("category") ||
      p.dimensions.includes("transaction") ||
      p.category !== undefined;
    const filterRow = (row: Raw) => matchesFilter(p, row);
    const period = {
      from: p.period.from,
      to: p.period.to,
      days: dayCount(p.period.from, p.period.to),
      partial: p.period.partial,
    };
    const shape = (
      c: Acc | undefined,
      q: Acc | undefined,
      dims?: Record<string, unknown>,
    ): Record<string, Cell> => {
      const row: Record<string, Cell> = {};
      if (dims) for (const d of p.dimensions) row[d] = label(d, dims[d]);
      const curAcc = c ?? emptyAcc();
      const prevAcc = q ?? emptyAcc();
      for (const m of shownMeasures(p)) {
        const a = measureValue(m, curAcc);
        row[m] = a;
        if (p.compare) {
          const b = measureValue(m, prevAcc);
          row[`${m}_previous`] = b;
          row[`${m}_delta`] = a === null || b === null ? null : a - b;
          row[`${m}_delta_pct`] =
            a === null || b === null || b === 0
              ? null
              : Math.round(((a - b) / Math.abs(b)) * 1000) / 10;
        }
      }
      return row;
    };

    if (p.dimensions[0] === "transaction") {
      return {
        statements: [scan(p, p.period)],
        windows: [windowInterval(p.period)],
        needsCategories,
        filterRow,
        finish: ([rawRows], categoryOf) => {
          const total = emptyAcc();
          const candidates: {
            occurredAt: number;
            payee: string;
            direction: string;
            incoming: number;
            amountMinor: number;
            grp: GroupId | null;
          }[] = [];
          for (const r of rawRows) {
            const payee = String(r.payee_key);
            const grp = categoryOf(payee);
            if (!matchesCategory(grp, p.category)) continue;
            const incoming = Number(r.incoming);
            const direction = String(r.direction);
            const amountMinor = Number(r.amount_minor);
            const isNat = isNaturalRow(p.direction, incoming, direction);
            addRow(total, incoming, direction, amountMinor, isNat, 0);
            if (p.direction || incoming === 0) {
              candidates.push({
                occurredAt: Number(r.occurred_at),
                payee,
                direction,
                incoming,
                amountMinor,
                grp,
              });
            }
          }
          const byAmount = p.orderBy?.by === "amount";
          const sign = p.orderBy?.dir === "asc" ? 1 : -1;
          candidates.sort((a, b) => {
            const primary = byAmount
              ? (a.amountMinor - b.amountMinor) * sign
              : (a.occurredAt - b.occurredAt) * sign;
            return primary !== 0 ? primary : b.occurredAt - a.occurredAt;
          });
          const rows = candidates.slice(0, p.limit).map((c): Record<string, Cell> => {
            const { day, time } = jakartaTime(c.occurredAt);
            return {
              date: day,
              time,
              merchant: c.payee,
              category: label("category", c.grp ?? ""),
              amount: Math.round(c.amountMinor / 100),
              kind:
                c.incoming === 1
                  ? "incoming"
                  : c.direction === "credit"
                    ? "refund"
                    : "payment",
            };
          });
          const out: QueryResult = {
            period,
            rows,
            truncated: candidates.length > p.limit,
            total: shape(total, undefined),
          };
          if (rows.length === 0)
            out.note = "No counted transactions match. Missing records do not prove zero spending.";
          return out;
        },
      };
    }

    const previous = p.compare ? p.period.previous(p.compare) : undefined;
    const statements = [scan(p, p.period)];
    const windows = [windowInterval(p.period)];
    if (previous) {
      statements.push(scan(p, previous));
      windows.push(windowInterval(previous));
    }
    const needsTime = p.dimensions.some((d) => TIME_DIMENSIONS.has(d));
    const rollup = (rawRows: Raw[], categoryOf: CategoryResolver) => {
      const total = emptyAcc();
      const groups = new Map<string, { dims: Record<string, unknown>; acc: Acc }>();
      const med = wantsMedian(p);
      const medIncoming = p.direction === "incoming" ? 1 : 0;
      for (const r of rawRows) {
        const payee = String(r.payee_key);
        const grp = categoryOf(payee);
        if (!matchesCategory(grp, p.category)) continue;
        const incoming = Number(r.incoming);
        const direction = String(r.direction);
        const amountMinor = Number(r.amount_minor);
        const isNat = isNaturalRow(p.direction, incoming, direction);
        const medK = med && incoming === medIncoming ? 1 : 0;
        addRow(total, incoming, direction, amountMinor, isNat, medK);
        if (p.dimensions.length) {
          const jt = needsTime ? jakartaTime(Number(r.occurred_at)) : undefined;
          const dims: Record<string, unknown> = {};
          const parts: string[] = [];
          for (const d of p.dimensions) {
            const v = dimValue(d, grp, payee, jt);
            dims[d] = v;
            parts.push(String(v));
          }
          const key = parts.join("\u0001");
          let entry = groups.get(key);
          if (!entry) {
            entry = { dims, acc: emptyAcc() };
            groups.set(key, entry);
          }
          addRow(entry.acc, incoming, direction, amountMinor, isNat, medK);
        }
      }
      return { total, groups };
    };
    return {
      statements,
      windows,
      needsCategories,
      filterRow,
      finish: (results, categoryOf) => {
        const cur = rollup(results[0], categoryOf);
        const prev = previous
          ? rollup(results[1], categoryOf)
          : {
              total: emptyAcc(),
              groups: new Map<string, { dims: Record<string, unknown>; acc: Acc }>(),
            };
        let rows: Record<string, Cell>[];
        if (p.dimensions.length === 0) {
          rows = [shape(cur.total, previous ? prev.total : undefined)];
        } else {
          const keys = new Set([...cur.groups.keys(), ...prev.groups.keys()]);
          rows = [...keys].map((k) => {
            const c = cur.groups.get(k);
            const q = prev.groups.get(k);
            return shape(c?.acc, q?.acc, (c ?? q)!.dims);
          });
          // Time dimensions read oldest first. Everything else reads biggest first.
          const first = p.dimensions[0];
          const rank = (r: Record<string, Cell>) =>
            first === "weekday"
              ? WEEKDAYS.indexOf(String(r.weekday))
              : first === "hour"
                ? Number(r.hour)
                : String(r[first] ?? "");
          const byTime = ["day", "week", "month", "weekday", "hour"].includes(first);
          if (p.orderBy) {
            const { by, dir } = p.orderBy;
            const sign = dir === "asc" ? 1 : -1;
            rows.sort((a, b) => {
              const x = a[by];
              const y = b[by];
              if (x === y) return 0;
              if (x === null) return 1;
              if (y === null) return -1;
              return (x < y ? -1 : 1) * sign;
            });
          } else if (byTime) {
            rows.sort((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0));
          } else {
            const m = shownMeasures(p)[0];
            rows.sort(
              (a, b) =>
                Number(b[m] ?? -Infinity) - Number(a[m] ?? -Infinity) ||
                String(a[first] ?? "").localeCompare(String(b[first] ?? "")),
            );
          }
        }
        const medianOnly = shownMeasures(p).length === 0; // the rows would carry nothing but labels
        const truncated = !medianOnly && rows.length > p.limit;
        rows = medianOnly ? [] : rows.slice(0, p.limit);

        const out: QueryResult = { period, rows, truncated };
        if (previous) out.compared = { ...previous, days: dayCount(previous.from, previous.to) };
        if (p.dimensions.length) {
          out.total = shape(cur.total, previous ? prev.total : undefined);
          if (wantsMedian(p)) {
            // over every group, before the limit cuts rows
            const values = [...cur.groups.values()]
              .filter(({ acc }) => acc.med_k > 0)
              .map(
                ({ acc }) =>
                  (p.direction === "incoming" ? acc.incoming_minor : acc.spent_minor) / 100,
              );
            const median = medianOf(values);
            out.total.median = median === null ? null : Math.round(median);
            out.total.median_groups = values.length;
            if (medianOnly)
              out.note =
                "median is the median of the per-group Spent over median_groups groups. Groups with no counted rows are absent. rows is empty; add another measure to list the groups.";
          }
        }
        if (cur.total.n_rows === 0 && prev.total.n_rows === 0)
          out.note =
            "No counted transactions in this period. Missing records do not prove zero spending.";
        return out;
      },
    };
  } catch (error) {
    if (error instanceof BadQuery) return { error: error.message };
    return { error: "Query failed." };
  }
}

/** Runs a spec for one verified Owner. Every statement binds the Owner once, in the scope prefix. */
export async function runQuery(
  db: D1Database,
  owner: string,
  today: string,
  raw: unknown,
  session?: QuerySession,
): Promise<QueryResult | Failure> {
  const plan = planQuery(raw, today);
  if ("error" in plan) return plan;
  try {
    if (session) {
      if (session.owner !== owner) return { error: "Query failed." };
      const [windows, categoryOf] = await Promise.all([
        session.readWindows(plan.windows),
        session.resolver(plan.needsCategories),
      ]);
      return plan.finish(
        windows.map((rows) => rows.filter(plan.filterRow)),
        categoryOf,
      );
    }
    const categoryOf = await (plan.needsCategories
      ? loadCategoryResolver(db, owner)
      : loadOwnResolver(db, owner));
    const results = await db.batch<Raw>(
      plan.statements.map((s) => db.prepare(s.sql).bind(...scopedParams(s, owner))),
    );
    return plan.finish(
      results.map(({ results: rows }) => rows),
      categoryOf,
    );
  } catch {
    return { error: "Query failed." }; // never echo internals
  }
}
