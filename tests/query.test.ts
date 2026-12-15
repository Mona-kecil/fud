// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- results are model-facing JSON; each test narrows the shape it asserts on */
import type { D1Database } from "@cloudflare/workers-types";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, test } from "vitest";
import { calc } from "../domain/calc";
import { resolveCategories } from "../domain/groupSuggestion";
import { applyMigrations } from "../scripts/local-schema.mjs";
import { readCategories } from "../worker/category-book";
import { meter } from "../worker/metrics";
import { createQuerySession, planQuery, resolvePeriod, runQuery } from "../worker/query";
import { all, facts, spent } from "./fixtures/ask-expected";
import { B_ONLY, OWNER_A, OWNER_B, TODAY, fixtureRows, seedFixture } from "./fixtures/ask-fixture";

// Two Owners share one table. The expected values come from hand-written SQL over a plain copy
// of the same rows, never from the translator.
let runtime: Miniflare;
let db: D1Database;
const seen: string[] = [];
const spy = {
  prepare: (sql: string) => (seen.push(sql), db.prepare(sql)),
  batch: (statements: never[]) => db.batch(statements),
} as unknown as D1Database;

beforeAll(async () => {
  runtime = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response()}}",
    d1Databases: ["DB"],
  });
  db = (await runtime.getD1Database("DB")) as unknown as D1Database;
  await applyMigrations(db);
  await seedFixture(db);
}, 60_000);
afterAll(async () => runtime?.dispose());

const ask = (owner: string, spec: unknown, database = db) =>
  runQuery(database, owner, TODAY, spec) as Promise<any>;
const qa = (spec: unknown) => ask(OWNER_A, spec);
const qb = (spec: unknown) => ask(OWNER_B, spec);
const failed = async (spec: unknown, owner = OWNER_A) => "error" in (await ask(owner, spec));

const ms = (d: string) => Date.parse(`${d}T00:00:00+07:00`);
const win = (from: string, to: string) =>
  `occurred_at >= ${ms(from)} AND occurred_at < ${ms(to) + 86400000}`;
const counted = (owner: string) =>
  `owner = '${owner}' AND currency = 'IDR' AND (grp IS NULL OR grp <> 'own')`;
const rows = (sql: string) => all(sql) as any[];
const median = (xs: number[]) => {
  const s = [...xs].sort((x, y) => x - y);
  return (s[Math.floor(s.length / 2)] + s[Math.floor((s.length - 1) / 2)]) / 2;
};
const dayExpr = "date(occurred_at/1000+25200,'unixepoch')";
const SIGNED = "CASE direction WHEN 'debit' THEN amount_minor ELSE -amount_minor END";

test("the fixture keeps both Owners' rows and no guessed category", async () => {
  const counts = Object.fromEntries(
    rows("SELECT owner, count(*) n FROM tx GROUP BY owner").map((r) => [r.owner, r.n]),
  );
  expect(counts[OWNER_A]).toBeGreaterThan(2900);
  expect(counts[OWNER_B]).toBeGreaterThan(900);
  expect(
    await db
      .prepare("SELECT COUNT(*) AS n FROM transactions WHERE userId = ?")
      .bind(OWNER_A)
      .first("n"),
  ).toBe(counts[OWNER_A]);
  // A name with no saved category would take the app's guess. Keep the fixture free of guesses.
  for (const owner of [OWNER_A, OWNER_B]) {
    const { payees, hints } = await readCategories(db, owner);
    const names = fixtureRows()
      .filter((r) => r.owner === owner)
      .map((r) => ({ counterparty: r.payeeKey }));
    expect(resolveCategories(names, payees, hints).suggestions.size).toBe(0);
  }
});

// ---- the translator agrees with independent SQL ----

test("periods, merchants, categories and measures match the reference", async () => {
  const one = async (period: string, extra: object = {}, measure = "spent") =>
    (await qa({ measures: [measure], filter: { period, ...extra } })).rows[0][measure];
  expect(await one("2026-10")).toBe(facts.month);
  expect(await one("today")).toBe(facts.today);
  expect(await one("yesterday")).toBe(facts.yday);
  expect(await one("this_week")).toBe(facts.weekMon);
  expect(await one("last_7_days")).toBe(facts.last7);
  expect(await one("2026-10", { merchant: "grab" })).toBe(facts.grab);
  expect(await one("2026-10", { merchant: "GRAB* A-4K9Q2L" })).toBe(facts.grab);
  expect(await one("2026-10", { category: "Makan & minum" })).toBe(facts.food);
  expect(await one("2026-10", { category: "food" })).toBe(facts.food);
  expect(await one("2026-10", { category: "Langganan" })).toBe(facts.subs);
  expect(await one("2026-10", {}, "incoming")).toBe(facts.incoming);
  const refunds = (
    await qa({ measures: ["spent", "count"], filter: { period: "2026-10", direction: "credit" } })
  ).rows[0];
  expect(refunds).toEqual({ spent: -216000, count: 2 });
  const cats = (
    await qa({
      measures: ["spent"],
      dimensions: ["category"],
      filter: { period: "last_12_months" },
    })
  ).rows.map((r: any) => r.category);
  expect(cats).not.toContain("Rekening sendiri");
  const months = await qa({
    measures: ["spent"],
    dimensions: ["month"],
    filter: { period: "last_12_months" },
  });
  const total = months.rows.reduce((s: number, x: any) => s + x.spent, 0);
  expect(total).toBe(months.total.spent);
  expect(total).toBe(spent("2025-11-01", TODAY));
});

test("weekday reads Monday first, week names its Monday, avg and count agree", async () => {
  const wd = await qa({
    measures: ["spent"],
    dimensions: ["weekday"],
    filter: { period: "2026-10" },
  });
  expect(wd.rows.map((x: any) => x.weekday)).toEqual([
    "Senin",
    "Selasa",
    "Rabu",
    "Kamis",
    "Jumat",
    "Sabtu",
    "Minggu",
  ]);
  expect(wd.rows[5].spent).toBe(Math.round(facts.wdMonth.sums[5]));
  const weeks = await qa({
    measures: ["spent"],
    dimensions: ["week"],
    filter: { period: "last_14_days" },
  });
  expect(weeks.rows.every((x: any) => new Date(x.week + "T00:00:00Z").getUTCDay() === 1)).toBe(
    true,
  );
  const r = (
    await qa({
      measures: ["count", "avg_spent", "spent"],
      filter: { period: "2026-10", merchant: "indomaret" },
    })
  ).rows[0];
  const e = rows(
    `SELECT count(*) c, round(avg(amount_minor)/100.0) a FROM tx WHERE owner='owner_a' AND payee_key LIKE '%INDOMARET%' AND incoming = 0 AND direction = 'debit' AND ${win("2026-10-01", TODAY)}`,
  )[0];
  expect(r.count).toBe(e.c);
  expect(r.avg_spent).toBe(e.a);
});

test("partial months, windows and compare follow the day the answer stops", async () => {
  const m = resolvePeriod("2026-10", TODAY);
  expect([m.from, m.to, m.partial]).toEqual(["2026-10-01", TODAY, true]);
  expect(m.previous("previous_period")).toEqual({ from: "2026-09-01", to: "2026-09-30" });
  expect(m.previous("previous_period_to_date")).toEqual({ from: "2026-09-01", to: "2026-09-24" });
  const s = resolvePeriod("2026-09", TODAY);
  expect([s.to, s.partial]).toEqual(["2026-09-30", false]);
  expect(s.previous("previous_period_to_date")).toEqual({ from: "2026-08-01", to: "2026-08-30" });
  expect(resolvePeriod("2026-03", TODAY).previous("previous_period_to_date")).toEqual({
    from: "2026-02-01",
    to: "2026-02-28",
  });
  const w = resolvePeriod("this_week", TODAY);
  expect([w.from, w.to]).toEqual(["2026-10-19", TODAY]);
  expect(w.previous("previous_period_to_date")).toEqual({ from: "2026-10-12", to: "2026-10-17" });
  expect(w.previous("previous_period")).toEqual({ from: "2026-10-12", to: "2026-10-18" });
  const l = resolvePeriod("last_3_months", TODAY);
  expect([l.from, l.to]).toEqual(["2026-08-01", TODAY]);
  expect(l.previous("previous_period_to_date")).toEqual({ from: "2026-05-01", to: "2026-07-24" });
  expect(resolvePeriod("last_7_days", TODAY).previous("previous_period")).toEqual({
    from: "2026-10-11",
    to: "2026-10-17",
  });
  expect(resolvePeriod("2026-01-31..2026-02-15", TODAY).previous("previous_period")).toEqual({
    from: "2026-01-15",
    to: "2026-01-30",
  });
  const mtd = resolvePeriod("2026-10-01..2026-10-24", TODAY);
  expect(mtd.previous("previous_period_to_date")).toEqual({ from: "2026-09-01", to: "2026-09-24" });
  expect(mtd.previous("previous_period")).toEqual({ from: "2026-09-01", to: "2026-09-30" });
  const early = resolvePeriod("2026-09-01..2026-09-07", TODAY);
  expect(early.previous("previous_period_to_date")).toEqual({
    from: "2026-08-01",
    to: "2026-08-07",
  });
  expect(early.previous("previous_period")).toEqual({ from: "2026-08-25", to: "2026-08-31" });

  const toDate = await qa({
    measures: ["spent"],
    filter: { period: "2026-10" },
    compare: "previous_period_to_date",
  });
  expect(toDate.rows[0]).toMatchObject({
    spent: facts.month,
    spent_previous: facts.prevTo,
    spent_delta: facts.month - facts.prevTo,
  });
  expect([toDate.compared.from, toDate.compared.to]).toEqual(["2026-09-01", "2026-09-24"]);
  const full = await qa({
    measures: ["spent"],
    filter: { period: "2026-10" },
    compare: "previous_period",
  });
  expect(full.rows[0].spent_previous).toBe(spent("2026-09-01", "2026-09-30"));
  const total = await qa({
    measures: ["spent"],
    dimensions: ["month"],
    filter: { period: "last_3_months", merchant: "alfamart" },
  });
  expect(Object.keys(total.total)).toEqual(["spent"]);
  const cat = await qa({
    measures: ["spent"],
    filter: { period: "2026-10-01..2026-10-24", category: "Belanja dapur" },
    compare: "previous_period_to_date",
  });
  expect(cat.rows[0].spent_previous).toBe(spent("2026-09-01", "2026-09-24", "grp = 'groceries'"));
  const jump = await qa({
    measures: ["spent"],
    dimensions: ["category"],
    filter: { period: "2026-10" },
    compare: "previous_period_to_date",
    orderBy: { by: "spent_delta" },
    limit: 3,
  });
  expect(jump.rows[0].category).toBe("Hiburan");
  expect(
    await qa({ measures: ["spent"], filter: { period: "2026-10-01..2026-12-31" } }),
  ).toMatchObject({ period: { to: TODAY } });
  for (const p of ["2026-11", "2026-13", "foo", "2026-10-30..2026-10-31", "last_0_days", "", 5])
    expect(await failed({ measures: ["spent"], filter: { period: p } }), String(p)).toBe(true);
});

test("compare rules: only merchant, category, weekday; a missing side reads zero or null", async () => {
  for (const dimensions of [["day"], ["month"], ["week"], ["hour"], ["transaction"]])
    expect(
      await failed({
        measures: ["spent"],
        dimensions,
        filter: { period: "2026-10" },
        compare: "previous_period",
      }),
      dimensions[0],
    ).toBe(true);
  const both = await qa({
    measures: ["spent", "avg_spent"],
    dimensions: ["merchant"],
    filter: { period: "2026-10", merchant: "arena" },
    compare: "previous_period",
  });
  expect(both.rows[0]).toMatchObject({
    merchant: "LANTERN ARENA CONCERT",
    spent: 1800000,
    spent_previous: 0,
    avg_spent_previous: null,
    avg_spent_delta: null,
    spent_delta_pct: null,
  });
});

// ---- transaction, hour, amount bounds and median ----

test("transaction lists single rows newest first and totals the whole set", async () => {
  const r = await qa({
    measures: ["count"],
    dimensions: ["transaction"],
    filter: { period: "today" },
  });
  const e = rows(
    `SELECT payee_key k, amount_minor/100 v, strftime('%H:%M', occurred_at/1000+25200,'unixepoch') t FROM tx WHERE ${counted(OWNER_A)} AND incoming = 0 AND ${win(TODAY, TODAY)} ORDER BY occurred_at DESC`,
  );
  expect(r.rows).toHaveLength(5);
  expect(Object.keys(r.rows[0])).toEqual([
    "date",
    "time",
    "merchant",
    "category",
    "amount",
    "kind",
  ]);
  expect(r.rows.map((x: any) => [x.merchant, x.amount, x.time])).toEqual(
    e.map((x) => [x.k, x.v, x.t]),
  );
  expect(r.rows[0]).toMatchObject({
    merchant: "NASI BLOSSOM",
    date: TODAY,
    kind: "payment",
    category: "Makan & minum",
  });
  expect(r.total).toEqual({ count: 5 });

  const cut = await qa({
    measures: ["count", "spent"],
    dimensions: ["transaction"],
    filter: { period: "2026-10" },
    limit: 3,
  });
  expect(cut.rows).toHaveLength(3);
  expect(cut.truncated).toBe(true);
  expect(cut.total.count).toBe(
    rows(
      `SELECT count(*) c FROM tx WHERE ${counted(OWNER_A)} AND incoming = 0 AND direction = 'debit' AND ${win("2026-10-01", TODAY)}`,
    )[0].c,
  );
  expect(
    (
      await qa({
        measures: ["count"],
        dimensions: ["transaction"],
        filter: { period: "today" },
        limit: 5,
      })
    ).truncated,
  ).toBe(false);
  expect(
    (
      await qa({
        measures: ["count"],
        dimensions: ["transaction"],
        filter: { period: "last_365_days" },
      })
    ).rows,
  ).toHaveLength(50);
  expect(
    (
      await qa({
        measures: ["count"],
        dimensions: ["transaction"],
        filter: { period: "last_365_days" },
        limit: 200,
      })
    ).rows,
  ).toHaveLength(200);
  expect(
    await failed({
      measures: ["count"],
      dimensions: ["transaction"],
      filter: { period: "today" },
      limit: 201,
    }),
  ).toBe(true);
});

test("transaction orders by date or amount only, and refunds and received money keep their kinds", async () => {
  const top = await qa({
    measures: ["count"],
    dimensions: ["transaction"],
    filter: { period: "2026-10" },
    orderBy: { by: "amount" },
    limit: 5,
  });
  const e = rows(
    `SELECT amount_minor/100 v FROM tx WHERE ${counted(OWNER_A)} AND incoming = 0 AND ${win("2026-10-01", TODAY)} ORDER BY amount_minor DESC LIMIT 5`,
  ).map((x) => x.v);
  expect(top.rows.map((x: any) => x.amount)).toEqual(e);
  const old = await qa({
    measures: ["count"],
    dimensions: ["transaction"],
    filter: { period: "2026-10" },
    orderBy: { by: "date", dir: "asc" },
    limit: 2,
  });
  expect(old.rows[0].date).toBe("2026-10-01");
  for (const by of ["merchant", "kind", "count", "occurred_at", "amount; DROP TABLE tx"])
    expect(
      await failed({
        measures: ["count"],
        dimensions: ["transaction"],
        filter: { period: "today" },
        orderBy: { by },
      }),
      by,
    ).toBe(true);
  const refunds = await qa({
    measures: ["count"],
    dimensions: ["transaction"],
    filter: { period: "2026-10", direction: "credit" },
  });
  expect(refunds.rows).toHaveLength(2);
  expect(refunds.rows.every((x: any) => x.kind === "refund")).toBe(true);
  const every = await qa({
    measures: ["count"],
    dimensions: ["transaction"],
    filter: { period: "2026-10" },
    limit: 200,
  });
  expect(every.rows.some((x: any) => x.kind === "refund")).toBe(true);
  expect(every.rows.some((x: any) => x.kind === "incoming")).toBe(false);
  const incoming = await qa({
    measures: ["incoming"],
    dimensions: ["transaction"],
    filter: { period: "2026-10", direction: "incoming" },
    limit: 200,
  });
  expect(incoming.rows.length).toBeGreaterThan(0);
  expect(incoming.rows.every((x: any) => x.kind === "incoming")).toBe(true);
  expect(incoming.rows.reduce((s: number, x: any) => s + x.amount, 0)).toBe(
    incoming.total.incoming,
  );
});

test("foreign currency and My accounts never appear; filters compose; shapes that cannot combine fail", async () => {
  expect(
    (
      await qa({
        measures: ["count"],
        dimensions: ["transaction"],
        filter: { period: "last_365_days", merchant: "GITHUB" },
      })
    ).rows,
  ).toHaveLength(0);
  expect(
    await failed({
      measures: ["count"],
      dimensions: ["transaction"],
      filter: { period: "last_365_days", category: "Rekening sendiri" },
    }),
  ).toBe(true);
  expect(
    await failed({ measures: ["count"], filter: { period: "last_365_days", category: "own" } }),
  ).toBe(true);
  const cats = new Set(
    (
      await qa({
        measures: ["count"],
        dimensions: ["transaction"],
        filter: { period: "last_365_days" },
        limit: 200,
      })
    ).rows.map((x: any) => x.category),
  );
  expect(cats.has("Rekening sendiri")).toBe(false);
  const sbux = await qa({
    measures: ["count"],
    dimensions: ["transaction"],
    filter: { period: "last_365_days", merchant: "starbucks" },
  });
  const e = rows(
    `SELECT ${dayExpr} d, amount_minor/100 v FROM tx WHERE ${counted(OWNER_A)} AND incoming = 0 AND payee_key = 'STARBUCKS' ORDER BY occurred_at DESC LIMIT 1`,
  )[0];
  expect([sbux.rows[0].date, sbux.rows[0].amount]).toEqual([e.d, e.v]);
  const subs = await qa({
    measures: ["count"],
    dimensions: ["transaction"],
    filter: { period: "2026-10", category: "Langganan" },
    limit: 200,
  });
  expect(subs.rows.every((x: any) => x.category === "Langganan")).toBe(true);
  expect(
    await failed({
      measures: ["count"],
      dimensions: ["transaction", "day"],
      filter: { period: "today" },
    }),
  ).toBe(true);
  expect(
    await failed({
      measures: ["count"],
      dimensions: ["transaction"],
      filter: { period: "2026-10" },
      compare: "previous_period",
    }),
  ).toBe(true);
});

test("hour reads the Jakarta clock, numerically, and combines with weekday", async () => {
  const r = await qa({
    measures: ["count"],
    dimensions: ["hour"],
    filter: { period: "last_365_days", category: "food" },
    limit: 200,
  });
  const e = rows(
    `SELECT CAST(strftime('%H', occurred_at/1000+25200,'unixepoch') AS INT) h, count(*) c FROM tx WHERE ${counted(OWNER_A)} AND incoming = 0 AND direction = 'debit' AND grp = 'food' AND ${win("2025-10-25", TODAY)} GROUP BY h ORDER BY h`,
  );
  expect(r.rows.map((x: any) => [x.hour, x.count])).toEqual(e.map((x) => [x.h, x.c]));
  const hours = r.rows.map((x: any) => x.hour);
  expect(hours).toEqual([...hours].sort((x: number, y: number) => x - y));
  expect(hours.indexOf(9)).toBeLessThan(hours.indexOf(10));
  const common = await qa({
    measures: ["count"],
    dimensions: ["hour"],
    filter: { period: "last_365_days", category: "food" },
    orderBy: { by: "count" },
    limit: 2,
  });
  expect(common.rows.map((x: any) => x.count)).toEqual(
    [...e]
      .sort((x, y) => y.c - x.c)
      .slice(0, 2)
      .map((x) => x.c),
  );
  expect(
    (await qa({ measures: ["count"], dimensions: ["hour"], filter: { period: "today" } })).rows.map(
      (x: any) => x.hour,
    ),
  ).toEqual([8, 9, 12, 16, 19]);
  expect(
    (
      await qa({
        measures: ["spent"],
        dimensions: ["weekday", "hour"],
        filter: { period: "2026-10" },
        limit: 200,
      })
    ).rows[0].weekday,
  ).toBe("Senin");
});

test("min_amount and max_amount bound each transaction, inclusively", async () => {
  const count = (cmp: string) =>
    rows(
      `SELECT count(*) c FROM tx WHERE ${counted(OWNER_A)} AND incoming = 0 AND direction = 'debit' AND ${win("2026-10-01", TODAY)} AND amount_minor ${cmp}`,
    )[0].c;
  expect(
    (await qa({ measures: ["count"], filter: { period: "2026-10", min_amount: 100001 } })).rows[0]
      .count,
  ).toBe(count("> 10000000"));
  expect(
    (await qa({ measures: ["count"], filter: { period: "2026-10", min_amount: 100000 } })).rows[0]
      .count,
  ).toBe(count(">= 10000000"));
  expect(count(">= 10000000") - count("> 10000000")).toBe(2); // two payments sit exactly on Rp 100.000
  const band = (
    await qa({
      measures: ["count", "spent"],
      filter: { period: "2026-10", min_amount: 50000, max_amount: 100000 },
    })
  ).rows[0];
  const e = rows(
    `SELECT count(*) c, sum(amount_minor)/100 s FROM tx WHERE ${counted(OWNER_A)} AND incoming = 0 AND direction = 'debit' AND ${win("2026-10-01", TODAY)} AND amount_minor BETWEEN 5000000 AND 10000000`,
  )[0];
  expect([band.count, band.spent]).toEqual([e.c, e.s]);
  expect(
    (
      await qa({
        measures: ["count"],
        filter: { period: "2026-10", min_amount: 100000, max_amount: 100000 },
      })
    ).rows[0].count,
  ).toBe(2);
  const big = await qa({
    measures: ["count"],
    dimensions: ["transaction"],
    filter: { period: "2026-10", min_amount: 500000 },
    limit: 200,
  });
  expect(big.rows.length > 0 && big.rows.every((x: any) => x.amount >= 500000)).toBe(true);
  for (const v of ["100000", "1 OR 1=1", null, true, [1], { $gt: 0 }, -1, 1.5, NaN, Infinity, 1e13])
    for (const k of ["min_amount", "max_amount"])
      expect(
        await failed({ measures: ["count"], filter: { period: "2026-10", [k]: v } }),
        `${k}=${JSON.stringify(v)}`,
      ).toBe(true);
  expect(
    await failed({
      measures: ["count"],
      filter: { period: "2026-10", min_amount: 200, max_amount: 100 },
    }),
  ).toBe(true);
  expect(
    await failed({ measures: ["count"], min_amount: 100, filter: { period: "2026-10" } }),
  ).toBe(true);
});

test("median is the median of per-group Spent and ignores groups of received money only", async () => {
  const daily = (owner: string, from: string, extra = "") =>
    rows(
      `SELECT ${dayExpr} d, sum(${SIGNED})/100.0 v FROM tx WHERE ${counted(owner)} AND incoming = 0 AND ${win(from, TODAY)} ${extra} GROUP BY d`,
    ).map((x) => Number(x.v));
  const days = daily(OWNER_A, "2026-08-01");
  const only = await qa({
    measures: ["median"],
    dimensions: ["day"],
    filter: { period: "last_3_months" },
  });
  expect(only.total.median).toBe(Math.round(median(days)));
  expect(only.total.median_groups).toBe(days.length);
  expect(only.rows).toEqual([]);
  expect(only.note).toMatch(/median_groups/);
  const some = await qa({
    measures: ["spent", "median"],
    dimensions: ["day"],
    filter: { period: "last_3_months" },
    limit: 5,
  });
  expect(some.rows).toHaveLength(5);
  expect(some.rows.every((x: any) => !("median" in x))).toBe(true);
  expect(some.total.median_groups).toBe(days.length);
  expect(some.total.median).toBe(only.total.median);
  expect(
    await failed({
      measures: ["spent", "median"],
      dimensions: ["day"],
      filter: { period: "2026-10" },
      orderBy: { by: "median" },
    }),
  ).toBe(true);
  const small = await qa({
    measures: ["median"],
    dimensions: ["day"],
    filter: { period: "2026-10", max_amount: 50000 },
  });
  expect(small.total.median).toBe(
    Math.round(median(daily(OWNER_A, "2026-10-01", "AND amount_minor <= 5000000"))),
  );
  const pair = await qa({
    measures: ["median"],
    dimensions: ["day"],
    filter: { period: "2026-10-23..2026-10-24" },
  });
  const y = (await qa({ measures: ["spent"], filter: { period: "yesterday" } })).rows[0].spent;
  const t = (await qa({ measures: ["spent"], filter: { period: "today" } })).rows[0].spent;
  expect(pair.total.median).toBe(Math.round((y + t) / 2));
  // Received money lands in groups of its own; a group with nothing but that never counts as spending.
  const perMonth = rows(
    `SELECT substr(${dayExpr},1,7) m, sum(CASE WHEN incoming = 0 THEN ${SIGNED} END)/100.0 v, sum(incoming=0) k FROM tx WHERE ${counted(OWNER_A)} AND ${win("2026-05-01", TODAY)} GROUP BY m`,
  );
  const byMonth = await qa({
    measures: ["median"],
    dimensions: ["month"],
    filter: { period: "last_6_months" },
  });
  expect(byMonth.total.median).toBe(
    Math.round(median(perMonth.filter((x) => x.k > 0).map((x) => Number(x.v)))),
  );
  const income = rows(
    `SELECT substr(${dayExpr},1,7) m, sum(amount_minor)/100.0 v FROM tx WHERE ${counted(OWNER_A)} AND incoming = 1 AND ${win("2026-05-01", TODAY)} GROUP BY m`,
  ).map((x) => Number(x.v));
  const received = await qa({
    measures: ["median"],
    dimensions: ["month"],
    filter: { period: "last_6_months", direction: "incoming" },
  });
  expect(received.total.median).toBe(Math.round(median(income)));
  expect(received.total.median_groups).toBe(income.length);
  for (const spec of [
    { measures: ["median"], filter: { period: "2026-10" } },
    { measures: ["median"], dimensions: ["transaction"], filter: { period: "2026-10" } },
    {
      measures: ["median"],
      dimensions: ["day"],
      filter: { period: "2026-10" },
      compare: "previous_period",
    },
  ])
    expect(await failed(spec), JSON.stringify(spec)).toBe(true);
});

// ---- Owner isolation ----

const everyDimension = [
  "day",
  "weekday",
  "week",
  "month",
  "hour",
  "merchant",
  "category",
  "transaction",
];
const filters: Record<string, object> = {
  none: {},
  merchant: { merchant: "lantern" },
  category: { category: ["food", "groceries", "other", "Belum dikategorikan"] },
  direction: { direction: "credit" },
  incoming: { direction: "incoming" },
  amounts: { min_amount: 1, max_amount: 999999999 },
};

test.each(everyDimension)("%s filters read only the asking Owner's rows", async (dimension) => {
  const bRows = JSON.stringify(
    rows(`SELECT payee_key FROM tx WHERE owner = '${OWNER_B}'`).map((r) => r.payee_key),
  );
  expect(bRows).toContain(B_ONLY[0]);
  for (const [name, filter] of Object.entries(filters)) {
    const spec = {
      measures: ["spent", "count"],
      dimensions: [dimension],
      filter: { period: "last_365_days", ...filter },
      limit: 200,
    };
    const a = JSON.stringify(await qa(spec));
    for (const name of B_ONLY) expect(a, `${dimension}/${name}`).not.toContain(name);
    expect(a).not.toMatch(/owner_b|b\d{5}/);
    expect(a, `${dimension}/${name}`).not.toContain('"error"');
  }
});

test("each Owner's total matches only their own reference", async () => {
  const expected = (owner: string) =>
    Math.round(
      Number(
        rows(
          `SELECT SUM(${SIGNED})/100.0 v FROM tx WHERE ${counted(owner)} AND incoming = 0 AND ${win("2025-10-25", TODAY)}`,
        )[0].v,
      ),
    );
  expect(
    (await qa({ measures: ["spent"], filter: { period: "last_365_days" } })).rows[0].spent,
  ).toBe(expected(OWNER_A));
  expect(
    (await qb({ measures: ["spent"], filter: { period: "last_365_days" } })).rows[0].spent,
  ).toBe(expected(OWNER_B));
  expect(expected(OWNER_A)).not.toBe(expected(OWNER_B));
});

test("Owner B sees B's merchants, hours, amounts and medians, and A sees none of them", async () => {
  const t = await qb({
    measures: ["count"],
    dimensions: ["transaction"],
    filter: { period: "last_365_days" },
    limit: 200,
  });
  expect(t.rows.some((x: any) => B_ONLY.includes(x.merchant))).toBe(true);
  const hours = (owner: string) =>
    rows(
      `SELECT CAST(strftime('%H', occurred_at/1000+25200,'unixepoch') AS INT) h, count(*) c FROM tx WHERE ${counted(owner)} AND incoming = 0 AND direction = 'debit' AND ${win("2025-10-25", TODAY)} GROUP BY h ORDER BY h`,
    ).map((x) => [x.h, x.c]);
  const spec = {
    measures: ["count"],
    dimensions: ["hour"],
    filter: { period: "last_365_days" },
    limit: 200,
  };
  expect((await qa(spec)).rows.map((x: any) => [x.hour, x.count])).toEqual(hours(OWNER_A));
  expect((await qb(spec)).rows.map((x: any) => [x.hour, x.count])).toEqual(hours(OWNER_B));
  expect(hours(OWNER_A)).not.toEqual(hours(OWNER_B));
  // B holds the only rows above Rp 25.000.000.
  const big = { period: "last_365_days", min_amount: 25000001, direction: "incoming" };
  expect((await qa({ measures: ["count"], filter: big })).rows[0].count).toBe(0);
  const bi = await qb({
    measures: ["incoming"],
    dimensions: ["transaction"],
    filter: big,
    limit: 200,
  });
  expect(
    bi.rows.length > 0 && bi.rows.every((x: any) => x.merchant === "GAJI RAHASIA OWNER B"),
  ).toBe(true);
  expect(
    (await qa({ measures: ["incoming"], dimensions: ["transaction"], filter: big, limit: 200 }))
      .rows,
  ).toHaveLength(0);
  const rahasia = {
    measures: ["count"],
    dimensions: ["transaction"],
    filter: { period: "last_365_days", merchant: "RAHASIA" },
  };
  expect((await qa(rahasia)).rows).toHaveLength(0);
  expect((await qb(rahasia)).rows.length).toBeGreaterThan(0);
  const med = { measures: ["median"], dimensions: ["month"], filter: { period: "last_6_months" } };
  expect((await qa(med)).total.median).not.toBe((await qb(med)).total.median);
  // A name both Owners use reads only the asking Owner's rows.
  const lantern = {
    measures: ["spent"],
    filter: { period: "last_12_months", merchant: "kopi lantern" },
  };
  const both = rows(
    `SELECT owner, round(sum(amount_minor)/100.0) s FROM tx WHERE payee_key='KOPI LANTERN' AND incoming=0 AND direction='debit' AND occurred_at >= ${ms("2025-11-01")} GROUP BY owner`,
  );
  expect((await qa(lantern)).rows[0].spent).toBe(both.find((r) => r.owner === OWNER_A)!.s);
  expect((await qb(lantern)).rows[0].spent).toBe(both.find((r) => r.owner === OWNER_B)!.s);
  expect((await qa(lantern)).rows[0].spent).not.toBe(both.reduce((s, r) => s + r.s, 0));
});

test("an Owner with no record sees nothing", async () => {
  const none = await ask("owner_c", {
    measures: ["spent", "count"],
    dimensions: ["category"],
    filter: { period: "last_365_days" },
  });
  expect(none.rows).toEqual([]);
  expect(none.note).toMatch(/No counted transactions/);
});

test("no field can name an Owner", async () => {
  const probes = [
    {
      measures: ["count"],
      dimensions: ["transaction"],
      filter: { period: "today", owner: OWNER_B },
    },
    {
      measures: ["count"],
      dimensions: ["transaction"],
      owner: OWNER_B,
      filter: { period: "today" },
    },
    { measures: ["count"], dimensions: ["owner"], filter: { period: "today" } },
    { measures: ["median"], dimensions: ["owner"], filter: { period: "today" } },
    {
      measures: ["count"],
      dimensions: ["transaction"],
      filter: { period: "today", min_amount: 1, owner_id: OWNER_B },
    },
    { measures: ["spent"], filter: { period: "2026-10", userId: OWNER_B } },
    JSON.parse(
      `{"measures":["count"],"dimensions":["transaction"],"filter":{"period":"today","__proto__":{"owner":"owner_b"}}}`,
    ),
  ];
  for (const probe of probes) expect(await failed(probe), JSON.stringify(probe)).toBe(true);
});

// ---- Strict keys and injection ----

test("unknown keys and malformed fields fail with a message the model can act on", async () => {
  const period = { period: "2026-10" };
  for (const spec of [
    null,
    [],
    { measures: ["spent"] },
    { measures: [], filter: period },
    { measures: ["spent", "spent"], filter: period },
    { measures: ["spent", "count", "avg_spent", "incoming", "median"], filter: period },
    { measures: ["spent"], dimensions: ["day", "day"], filter: period },
    { measures: ["spent"], dimensions: ["day", "month", "hour"], filter: period },
    { measures: ["spent"], filter: { ...period, direction: "sideways" } },
    { measures: ["spent"], filter: { ...period, merchant: "" } },
    { measures: ["spent"], filter: { ...period, merchant: "x".repeat(81) } },
    { measures: ["spent"], filter: { ...period, category: [] } },
    { measures: ["spent"], filter: { ...period, category: "Hiburanku" } },
    { measures: ["spent"], filter: period, orderBy: { by: "spent", dir: "up" } },
    { measures: ["spent"], filter: period, orderBy: { by: "spent", extra: 1 } },
    { measures: ["spent"], filter: period, limit: 0 },
    { measures: ["spent"], filter: period, compare: "last_year" },
  ])
    expect(await failed(spec), JSON.stringify(spec)).toBe(true);
  const result = await qa({ measures: ["spent"], filter: period, extra: 1 });
  expect(result.error).toMatch(/Unknown field "extra" in query/);
});

test("injection probes arrive as bound parameters; no statement carries a payload; the table survives", async () => {
  seen.length = 0;
  const before = await db.prepare("SELECT COUNT(*) AS n FROM transactions").first("n");
  const payloads = [
    "1 OR 1=1",
    "0; DROP TABLE transactions; --",
    "' OR userId='owner_b' --",
    "1) OR (1=1",
    "100000 --",
    "\u0000",
    "1e3",
    "0x10",
  ];
  const shapes = (v: unknown) => [
    { measures: ["count"], filter: { period: "2026-10", min_amount: v } },
    { measures: ["count"], filter: { period: "2026-10", max_amount: v } },
    {
      measures: ["count"],
      dimensions: ["transaction"],
      filter: { period: "2026-10", min_amount: v, max_amount: v },
    },
    { measures: ["median"], dimensions: ["day"], filter: { period: "2026-10", min_amount: v } },
  ];
  for (const v of payloads)
    for (const s of shapes(v)) expect(await failed(s), `accepted ${JSON.stringify(v)}`).toBe(true);
  const strings = [
    "' OR 1=1 --",
    "'; DROP TABLE transactions; --",
    "%",
    "_",
    "RAHASIA",
    "' UNION SELECT _id,userId,0,0,0,0,0 FROM transactions --",
  ];
  for (const v of strings)
    for (const dimensions of [["transaction"], ["hour"], ["day"], ["merchant"], ["category"]]) {
      const r = await ask(
        OWNER_A,
        {
          measures: ["count"],
          dimensions,
          filter: {
            period: "last_365_days",
            merchant: v,
            category: v,
            min_amount: 1,
            max_amount: 999999999,
          },
        },
        spy,
      );
      expect("error" in r, `${v} ${dimensions}`).toBe(true); // category is not a label
      const m = await ask(
        OWNER_A,
        {
          measures: ["count"],
          dimensions,
          filter: { period: "last_365_days", merchant: v, min_amount: 1, max_amount: 999999999 },
        },
        spy,
      );
      expect(!("error" in m) && (m.rows.length === 0 || dimensions[0] !== "transaction")).toBe(
        true,
      );
      expect(JSON.stringify(m)).not.toMatch(/owner_b/);
      for (const name of B_ONLY) expect(JSON.stringify(m)).not.toContain(name);
    }
  for (const by of [
    "amount; DROP TABLE transactions",
    "occurred_at",
    "amount_minor DESC; --",
    "date, (SELECT 1)",
  ])
    expect(
      await failed({
        measures: ["count"],
        dimensions: ["transaction"],
        filter: { period: "today" },
        orderBy: { by },
      }),
      by,
    ).toBe(true);
  expect(
    await failed({
      measures: ["count"],
      dimensions: ["transaction"],
      filter: { period: "today" },
      orderBy: { by: "date", dir: "desc; DROP TABLE transactions" },
    }),
  ).toBe(true);
  expect(
    await failed({
      measures: ["count"],
      dimensions: ["hour; DROP TABLE transactions"],
      filter: { period: "today" },
    }),
  ).toBe(true);
  expect(
    await failed({
      measures: ["median; DROP TABLE transactions"],
      dimensions: ["day"],
      filter: { period: "today" },
    }),
  ).toBe(true);
  expect(
    await failed({
      measures: ["count"],
      dimensions: ["transaction"],
      filter: { period: "today" },
      limit: "5; DROP TABLE transactions",
    }),
  ).toBe(true);
  expect(
    await failed({ measures: ["spent"], filter: { period: "2026-10..2026-10', 'x') OR 1=1 --" } }),
  ).toBe(true);
  // A valid numeric bound is a parameter, never text in the statement.
  seen.length = 0;
  await ask(
    OWNER_A,
    {
      measures: ["count"],
      dimensions: ["transaction"],
      filter: { period: "2026-10", min_amount: 123457, max_amount: 987653 },
      orderBy: { by: "amount" },
    },
    spy,
  );
  const statements = seen.filter(
    (sql) => sql.includes("FROM transactions") && sql.includes("occurredAt"),
  );
  expect(statements.length).toBeGreaterThan(0);
  expect(statements[0]).toMatch(/t\.amountMinor >= \?/);
  expect(statements[0]).toMatch(/t\.amountMinor <= \?/);
  expect(statements[0]).not.toMatch(/12345700|98765300|123457|987653/);
  for (const sql of statements) {
    expect(sql).not.toMatch(/DROP|UNION|OR 1=1|RAHASIA|owner_b/i);
    expect(sql).toMatch(/userId = \?/);
    expect(sql.match(/userId/g)).toHaveLength(1);
  }
  expect(await db.prepare("SELECT COUNT(*) AS n FROM transactions").first("n")).toBe(before);
});

test("planQuery touches no database and runQuery hides internals", async () => {
  expect(
    "statements" in planQuery({ measures: ["spent"], filter: { period: "today" } }, TODAY),
  ).toBe(true);
  expect(planQuery({ measures: ["nope"], filter: { period: "today" } }, TODAY)).toEqual({
    error: expect.stringMatching(/Unknown measure/),
  });
  const failing = () => Promise.reject(new Error("private-sqlite-detail"));
  const broken = {
    prepare: () => ({ bind: () => ({ all: failing, first: failing }) }),
  } as unknown as D1Database;
  expect(await ask(OWNER_A, { measures: ["spent"], filter: { period: "today" } }, broken)).toEqual({
    error: "Query failed.",
  });
});

// ---- Categories match what the app shows ----

test("category follows saved assignments first and a confident guess second", async () => {
  const guess = "owner_guess";
  await db.batch([
    db
      .prepare(
        `INSERT INTO inboundEmails (userId,_id,_creationTime,gmailMessageId,mailbox,"from",subject,receivedAt,parse) VALUES (?,'e',0,'g','m','f','s',0,'{"status":"unrecognized"}')`,
      )
      .bind(guess),
    ...[
      ["t1", "WARUNG SOTO", 100000],
      ["t2", "KOPI SENJA", 50000],
      ["t3", "BU TINI", 20000],
    ].map(([id, name, amount]) =>
      db
        .prepare(
          `INSERT INTO transactions (userId,_id,_creationTime,emailId,amountMinor,currency,direction,counterparty,payeeKey,occurredAt,parserId) VALUES (?,?,0,'e',?,'IDR','debit',?,?,?, 'fixture')`,
        )
        .bind(guess, id, amount, name, name, ms("2026-10-20")),
    ),
    // A saved assignment beats the keyword guess for this Payee.
    db
      .prepare(`INSERT INTO payees (userId,name,"group",ownerConfirmed) VALUES (?,?,?,0)`)
      .bind(guess, "KOPI SENJA", "personal"),
  ]);
  const byCategory = await ask(guess, {
    measures: ["spent"],
    dimensions: ["category"],
    filter: { period: "2026-10" },
  });
  expect(Object.fromEntries(byCategory.rows.map((r: any) => [r.category, r.spent]))).toEqual({
    "Makan & minum": 1000, // WARUNG SOTO: the app shows this guess too
    "Perawatan diri": 500,
    "Belum dikategorikan": 200,
  });
  expect(
    (await ask(guess, { measures: ["spent"], filter: { period: "2026-10", category: "food" } }))
      .rows[0].spent,
  ).toBe(1000);
  expect(
    (
      await ask(guess, {
        measures: ["spent"],
        filter: { period: "2026-10", category: "Belum dikategorikan" },
      })
    ).rows[0].spent,
  ).toBe(200);
  expect(
    (
      await ask(guess, {
        measures: ["spent"],
        filter: { period: "2026-10", category: ["food", "personal"] },
      })
    ).rows[0].spent,
  ).toBe(1500);
});

test("query stays linear in window rows and session reuses overlapping windows", async () => {
  const todayMeter = meter(db);
  await runQuery(todayMeter.database, OWNER_A, TODAY, {
    measures: ["spent"],
    filter: { period: "today" },
  });
  expect(todayMeter.stats.rowsRead).toBeLessThan(50);

  const yearMeter = meter(db);
  const session = createQuerySession(yearMeter.database, OWNER_A);
  const first = await runQuery(
    yearMeter.database,
    OWNER_A,
    TODAY,
    { measures: ["spent"], dimensions: ["month"], filter: { period: "last_12_months" } },
    session,
  );
  expect("error" in first).toBe(false);
  const afterFirst = yearMeter.stats.rowsRead;
  expect(afterFirst).toBeLessThan(4000);

  const second = await runQuery(
    yearMeter.database,
    OWNER_A,
    TODAY,
    { measures: ["spent"], dimensions: ["day"], filter: { period: "2026-10" } },
    session,
  );
  expect("error" in second).toBe(false);
  expect(yearMeter.stats.rowsRead).toBe(afterFirst);

  const wrongOwner = await runQuery(
    yearMeter.database,
    OWNER_B,
    TODAY,
    { measures: ["spent"], filter: { period: "today" } },
    session,
  );
  expect(wrongOwner).toEqual({ error: "Query failed." });
});

// ---- calc ----

test("calc follows the grammar, rounds, and rejects everything else", () => {
  const c = (e: string) => (calc(e) as { result: number }).result;
  expect(c("1+2*3")).toBe(7);
  expect(c("(19721000-17706000)/17706000*100")).toBe(
    Math.round(((19721000 - 17706000) / 17706000) * 100 * 1e6) / 1e6,
  );
  expect(c("-2^2")).toBe(-4);
  expect(c("2^3^2")).toBe(512);
  expect(c("round(10/3,2)")).toBe(3.33);
  expect(c("median(1,9,3,7)")).toBe(5);
  expect(c("0.2*74066000")).toBe(14813200);
  expect(c("sum(1,2,3)/avg(2,4)")).toBe(2);
  for (const bad of [
    "1/0",
    "process.exit()",
    "constructor",
    "1+",
    "((1)",
    "1e3",
    "Rp 5",
    "5; 6",
    "__proto__(1)",
    "toString(1)",
    "1_000",
    "median([1,2,3])",
    "",
    5,
    null,
  ])
    expect("error" in (calc(bad) as object), String(bad)).toBe(true);
});

test("calc takes 3000 characters, enough for 200 rupiah values, and fails cleanly past them", () => {
  const daily = Array.from({ length: 85 }, (_, i) => 100000 + i * 1000);
  const expr = `median(${daily.join(",")})`;
  expect(expr.length).toBeGreaterThan(500);
  expect((calc(expr) as { result: number }).result).toBe(median(daily));
  const max = Array.from({ length: 200 }, (_, i) => 90000000 + i).join(",");
  expect((calc(`median(${max})`) as { result: number }).result).toBeGreaterThan(0);
  expect("result" in (calc("1" + "+1".repeat(1499)) as object)).toBe(true); // 2999 characters
  expect("error" in (calc("1" + "+1".repeat(1500)) as object)).toBe(true); // 3001 characters
  const deep = calc("(".repeat(1400) + "1" + ")".repeat(1400)) as object;
  expect("error" in deep || "result" in deep).toBe(true);
  expect("error" in (calc("(".repeat(2990)) as object)).toBe(true);
});
