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
import { groups, type GroupId } from "../domain/groups";
import { payeeKey } from "../domain/payee";
import { effectiveCategories } from "./category-book";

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

// SQL fragments keyed by whitelisted names. They read the columns of ROWS below.
const DAY = "date(t.occurredAt/1000 + 25200, 'unixepoch')";
const DIM_SQL: Record<Exclude<Dimension, "transaction">, string> = {
  day: "day",
  weekday: "((CAST(strftime('%w', day) AS INTEGER) + 6) % 7)", // Monday = 0
  week: "date(day, '-6 days', 'weekday 1')", // the Monday that starts the week
  month: "substr(day, 1, 7)",
  hour: "CAST(strftime('%H', occurred_at/1000 + 25200, 'unixepoch') AS INTEGER)",
  merchant: "payee_key",
  category: "COALESCE(grp, '')",
};
const NAT: Record<"default" | Direction, string> = {
  default: "incoming = 0 AND direction = 'debit'",
  debit: "incoming = 0 AND direction = 'debit'",
  credit: "incoming = 0 AND direction = 'credit'",
  incoming: "incoming = 1",
};
const DIRECTION_WHERE: Record<Direction, string> = {
  debit: "incoming = 0 AND direction = 'debit'",
  credit: "incoming = 0 AND direction = 'credit'",
  incoming: "incoming = 1",
};
function measureSql(measure: Exclude<Measure, "median">, direction: Direction | undefined) {
  const nat = NAT[direction ?? "default"];
  switch (measure) {
    case "spent": // refunds subtract; incoming money is not a refund
      return "COALESCE(SUM(CASE WHEN incoming = 0 THEN (CASE direction WHEN 'debit' THEN amount_minor ELSE -amount_minor END) ELSE 0 END), 0) / 100.0";
    case "count":
      return `COALESCE(SUM(CASE WHEN ${nat} THEN 1 ELSE 0 END), 0)`;
    case "avg_spent": // gross average per payment, as on the Payee page
      return `SUM(CASE WHEN ${nat} THEN amount_minor ELSE 0 END) / 100.0 / NULLIF(SUM(CASE WHEN ${nat} THEN 1 ELSE 0 END), 0)`;
    case "incoming":
      return "COALESCE(SUM(CASE WHEN incoming = 1 THEN amount_minor ELSE 0 END), 0) / 100.0";
  }
}

// One Owner's rows with their effective category. Bound in order: the category JSON, the Owner,
// then the window in epoch milliseconds, which lets D1 use the Owner and time index.
const SCOPE =
  "WITH cat(key, grp) AS (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?))";
const ROWS = `SELECT t.payeeKey AS payee_key, cat.grp AS grp, t.direction AS direction, t.incoming AS incoming,
  t.amountMinor AS amount_minor, t.occurredAt AS occurred_at, t.currency AS currency, ${DAY} AS day
  FROM transactions t LEFT JOIN cat ON cat.key = t.payeeKey
  WHERE t.userId = ? AND t.occurredAt >= ? AND t.occurredAt < ?`;

type Param = string | number;
type Statement = { sql: string; params: Param[] };
type Raw = Record<string, number | string | null>;

/** The only place that orders the scope parameters ahead of a statement's own. */
const scopedParams = (statement: Statement, owner: string, categories: string): Param[] => [
  categories,
  owner,
  ...statement.params,
];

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

const TX_ORDER = { date: "occurred_at", amount: "amount_minor" } as const; // the only SQL ordering the listing can reach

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
function buildWhere(p: Parsed, w: Window): { where: string[]; params: Param[] } {
  const params: Param[] = [startMs(w.from), startMs(addDays(w.to, 1))];
  const where = ["currency = 'IDR'", "COALESCE(grp, '') != 'own'"];
  if (p.direction) where.push(`(${DIRECTION_WHERE[p.direction]})`);
  if (p.merchant !== undefined) {
    where.push("instr(payee_key, ?) > 0");
    params.push(p.merchant);
  }
  if (p.category) {
    const parts: string[] = [];
    if (p.category.ids.length) {
      parts.push(`grp IN (${p.category.ids.map(() => "?").join(",")})`);
      params.push(...p.category.ids);
    }
    if (p.category.ungrouped) parts.push("grp IS NULL");
    where.push(`(${parts.join(" OR ")})`);
  }
  if (p.minMinor !== undefined) {
    where.push("amount_minor >= ?");
    params.push(p.minMinor);
  }
  if (p.maxMinor !== undefined) {
    where.push("amount_minor <= ?");
    params.push(p.maxMinor);
  }
  return { where, params };
}

function aggregate(p: Parsed, w: Window, dims: Dimension[]): Statement {
  const { where, params } = buildWhere(p, w);
  const select = [
    "COUNT(*) AS n_rows",
    ...dims.map((d) => `${DIM_SQL[d as Exclude<Dimension, "transaction">]} AS "d_${d}"`),
    ...shownMeasures(p).map((m) => `${measureSql(m, p.direction)} AS "m_${m}"`),
    // the per-group value the median is taken over, and how many rows of that kind the group holds
    // (a group of only received money is not a spending group)
    ...(wantsMedian(p)
      ? [
          `${measureSql(p.direction === "incoming" ? "incoming" : "spent", p.direction)} AS "m__v"`,
          `SUM(CASE WHEN incoming = ${p.direction === "incoming" ? 1 : 0} THEN 1 ELSE 0 END) AS "m__k"`,
        ]
      : []),
  ].join(", ");
  const group = dims.length ? ` GROUP BY ${dims.map((d) => `"d_${d}"`).join(", ")}` : "";
  return {
    sql: `${SCOPE} SELECT ${select} FROM (${ROWS}) WHERE ${where.join(" AND ")}${group}`,
    params,
  };
}

/** dimension "transaction": single rows, same filters as aggregate(). */
function listing(p: Parsed): Statement {
  const { where, params } = buildWhere(p, p.period);
  if (!p.direction) where.push("incoming = 0"); // received money is not a payment; ask for direction "incoming" to list it
  const order = TX_ORDER[(p.orderBy?.by ?? "date") as keyof typeof TX_ORDER];
  const dir = (p.orderBy?.dir ?? "desc") === "asc" ? "ASC" : "DESC";
  return {
    sql: `${SCOPE} SELECT day, strftime('%H:%M', occurred_at/1000 + 25200, 'unixepoch') AS time, payee_key, grp, direction, incoming, amount_minor
      FROM (${ROWS}) WHERE ${where.join(" AND ")} ORDER BY ${order} ${dir}, occurred_at DESC LIMIT ?`,
    params: [...params, p.limit + 1],
  };
}

// ---- Results -------------------------------------------------------------------------------

const rupiah = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v)));
const label = (d: Dimension, v: unknown): Cell => {
  if (v === undefined) return "";
  if (d === "weekday") return WEEKDAYS[Number(v)];
  if (d === "hour") return Number(v);
  if (d === "category") return v === "" ? UNGROUPED : (CATEGORIES[v as GroupId] ?? String(v));
  return String(v);
};
const keyOf = (r: Raw, dims: Dimension[]) => dims.map((d) => String(r[`d_${d}`])).join("\u0001");
const medianOf = (xs: number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return (s[Math.floor(s.length / 2)] + s[Math.floor((s.length - 1) / 2)]) / 2;
};

type Plan = { statements: Statement[]; finish: (results: Raw[][]) => QueryResult };

/** Validates a spec and lays out the statements to run. Pure: it touches no database. */
export function planQuery(raw: unknown, today: string): Plan | Failure {
  try {
    const p = validate(raw, today);
    const period = {
      from: p.period.from,
      to: p.period.to,
      days: dayCount(p.period.from, p.period.to),
      partial: p.period.partial,
    };
    const shape = (c: Raw | undefined, q: Raw | undefined, src: Raw): Record<string, Cell> => {
      const row: Record<string, Cell> = {};
      for (const d of p.dimensions) row[d] = label(d, src[`d_${d}`]);
      for (const m of shownMeasures(p)) {
        const a = c ? rupiah(c[`m_${m}`]) : m === "avg_spent" ? null : 0;
        row[m] = a;
        if (p.compare) {
          const b = q ? rupiah(q[`m_${m}`]) : m === "avg_spent" ? null : 0;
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
        statements: [listing(p), aggregate(p, p.period, [])],
        finish: ([found, total]) => {
          const rows = found.slice(0, p.limit).map((r): Record<string, Cell> => ({
            date: String(r.day),
            time: String(r.time),
            merchant: String(r.payee_key),
            category: label("category", r.grp === null ? "" : r.grp),
            amount: Math.round(Number(r.amount_minor) / 100),
            kind: r.incoming === 1 ? "incoming" : r.direction === "credit" ? "refund" : "payment",
          }));
          const out: QueryResult = {
            period,
            rows,
            truncated: found.length > p.limit,
            total: shape(total[0], undefined, {}),
          };
          delete out.total!.transaction;
          if (rows.length === 0)
            out.note = "No counted transactions match. Missing records do not prove zero spending.";
          return out;
        },
      };
    }

    const previous = p.compare ? p.period.previous(p.compare) : undefined;
    const statements = [aggregate(p, p.period, p.dimensions)];
    if (previous) statements.push(aggregate(p, previous, p.dimensions));
    if (p.dimensions.length) {
      statements.push(aggregate(p, p.period, []));
      if (previous) statements.push(aggregate(p, previous, []));
    }
    return {
      statements,
      finish: (results) => {
        const cur = results[0];
        const prev = previous ? results[1] : [];
        const totals = p.dimensions.length ? results.slice(previous ? 2 : 1) : [];
        const prevByKey = new Map(prev.map((r) => [keyOf(r, p.dimensions), r]));
        const curByKey = new Map(cur.map((r) => [keyOf(r, p.dimensions), r]));
        const keys = new Set([...curByKey.keys(), ...prevByKey.keys()]);
        let rows = [...keys].map((k) => {
          const c = curByKey.get(k);
          const q = prevByKey.get(k);
          return shape(c, q, (c ?? q) as Raw);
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
        const medianOnly = shownMeasures(p).length === 0; // the rows would carry nothing but labels
        const truncated = !medianOnly && rows.length > p.limit;
        rows = medianOnly ? [] : rows.slice(0, p.limit);

        const out: QueryResult = { period, rows, truncated };
        if (previous) out.compared = { ...previous, days: dayCount(previous.from, previous.to) };
        if (p.dimensions.length) {
          out.total = shape(totals[0][0], totals[1]?.[0], {});
          for (const d of p.dimensions) delete out.total[d];
          if (wantsMedian(p)) {
            // over every group, before the limit cuts rows
            const values = cur.filter((r) => Number(r.m__k) > 0).map((r) => Number(r.m__v));
            const median = medianOf(values);
            out.total.median = median === null ? null : Math.round(median);
            out.total.median_groups = values.length;
            if (medianOnly)
              out.note =
                "median is the median of the per-group Spent over median_groups groups. Groups with no counted rows are absent. rows is empty; add another measure to list the groups.";
          }
        }
        if (![...cur, ...prev].some((r) => Number(r.n_rows) > 0))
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
): Promise<QueryResult | Failure> {
  const plan = planQuery(raw, today);
  if ("error" in plan) return plan;
  try {
    const { effective, names } = await effectiveCategories(db, owner);
    const known = new Set(names.map(({ payeeKey }) => payeeKey));
    const categories = JSON.stringify([...effective].filter(([name]) => known.has(name)));
    const results = await db.batch<Raw>(
      plan.statements.map((s) => db.prepare(s.sql).bind(...scopedParams(s, owner, categories))),
    );
    return plan.finish(results.map(({ results: rows }) => rows));
  } catch {
    return { error: "Query failed." }; // never echo internals
  }
}
