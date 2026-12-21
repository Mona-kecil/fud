import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect } from "vitest";
import { addDays, addMonths, daysInMonth, dayStart, localDate, shiftMonth } from "./calendar.ts";
import { category, lookupOf, minor, row } from "./fixtures.ts";
import type { Cadence, LocalDate, Month, TimeZone, Transaction } from "./model.ts";
import { repeatingSeries } from "./repeating.ts";

const hourMs = 3_600_000;
const cadences = ["week", "month", "quarter", "year"] as const;
const zones = ["WIB", "WITA", "WIT"] as const;

const dateAt = (last: LocalDate, cadence: Cadence, back: number): LocalDate => {
  switch (cadence) {
    case "week":
      return addDays(last, -7 * back);
    case "month":
      return addMonths(last, -back);
    case "quarter":
      return addMonths(last, -3 * back);
    case "year":
      return addMonths(last, -12 * back);
  }
};

type Spec = {
  cadence: Cadence;
  count: number;
  last: LocalDate;
  amount: number;
  zone: TimeZone;
  payee: string;
  direction: "out" | "in";
};

let serial = 0;
const paymentOn = (date: LocalDate, spec: Spec, back: number): Transaction =>
  row({
    id: `r${++serial}`,
    occurredAt: dayStart(date, spec.zone) + (back % 2 === 0 ? 12 : 3) * hourMs,
    money: { amount: minor(spec.amount), currency: "IDR" },
    payeeKey: spec.payee,
    counterparty: spec.payee,
    direction: spec.direction,
  });

const seriesRows = (spec: Spec) =>
  Array.from({ length: spec.count }, (_, back) =>
    paymentOn(dateAt(spec.last, spec.cadence, back), spec, back),
  );

const dateNear = gen
  .record({
    year: gen.int({ min: 2024, max: 2027 }),
    month: gen.int({ min: 1, max: 12 }),
    skip: gen.constantFrom(0, 1, 14, 27, 28, 29, 30, 31),
  })
  .map(({ year, month, skip }) =>
    addDays(`${year}-${String(month).padStart(2, "0")}-01` as LocalDate, skip),
  );

const amount = gen.oneOf(gen.int({ min: 1, max: 20 }), gen.int({ min: 1_000, max: 2_000_000 }));

const specGen = (counts: { min: number; max: number }) =>
  gen.record({
    cadence: gen.constantFrom(...cadences),
    count: gen.int(counts),
    last: dateNear,
    amount,
    zone: gen.constantFrom(...zones),
    payee: gen.constantFrom("A", "B"),
    direction: gen.constantFrom("out", "in"),
  });

const context = (spec: Spec) => ({
  asOf: dayStart(addDays(spec.last, 1), spec.zone) + 12 * hourMs,
  zone: spec.zone,
  dismissed: [],
});
const empty = lookupOf([]);

propTest(
  "repeating: an exact cadence with three or more payments is found with that cadence",
  property(specGen({ min: 3, max: 8 }), (spec, cx) => {
    cx.collect(spec.cadence);
    const found = repeatingSeries(seriesRows(spec), empty, context(spec));
    expect(found.map((series) => series.cadence)).toEqual([spec.cadence]);
    expect(found[0]?.rowIds).toHaveLength(spec.count);
    expect(found[0]?.amount).toBe(spec.amount);
  }).cover("year", 15),
);

propTest(
  "repeating: two series at one payee with clearly different amounts come back as two series",
  property(
    specGen({ min: 3, max: 6 }),
    gen.constantFrom(2, 3, 5, 10),
    gen.int({ min: 0, max: 5 }),
    (spec, factor, shift) => {
      const other = { ...spec, amount: spec.amount * factor, last: addDays(spec.last, -shift) };
      const found = repeatingSeries(
        [...seriesRows(spec), ...seriesRows(other)],
        empty,
        context(spec),
      );
      expect(found.map((series) => series.amount).sort((a, b) => a - b)).toEqual([
        spec.amount,
        other.amount,
      ]);
      expect(found.every((series) => series.cadence === spec.cadence)).toBe(true);
    },
  ),
);

propTest(
  "repeating: removing one middle payment still finds the series",
  property(specGen({ min: 4, max: 8 }), gen.int({ min: 1, max: 6 }), (spec, pick) => {
    const rows = seriesRows(spec);
    const removed = rows.filter((_, index) => index !== 1 + (pick % (spec.count - 2)));
    const found = repeatingSeries(removed, empty, context(spec));
    expect(found.map((series) => series.cadence)).toEqual([spec.cadence]);
    expect(found[0]?.rowIds).toHaveLength(spec.count - 1);
  }),
);

propTest(
  "repeating: fewer than three payments find nothing",
  property(specGen({ min: 0, max: 2 }), (spec) => {
    expect(repeatingSeries(seriesRows(spec), empty, context(spec))).toEqual([]);
  }),
);

const noise = gen.array(
  gen.record({
    day: gen.int({ min: 0, max: 400 }),
    amount: gen.constantFrom(100_000, 104_000, 500_000),
    payee: gen.constantFrom("A", "B", "C"),
    direction: gen.constantFrom("out", "in"),
  }),
  { maxLength: 4 },
);

const mixed = gen
  .record({
    first: gen.option(specGen({ min: 3, max: 6 })),
    second: gen.option(specGen({ min: 3, max: 6 })),
    scatter: noise,
    zone: gen.constantFrom(...zones),
    keys: gen.array(gen.int({ min: 0, max: 1000 }), { minLength: 1, maxLength: 40 }),
    lateDays: gen.int({ min: 0, max: 40 }),
  })
  .map((spec) => {
    const zone = spec.zone;
    const series = [spec.first, spec.second].flatMap((entry) =>
      entry === null
        ? []
        : seriesRows({ ...entry, zone }).map((payment, index) => ({
            ...payment,
            money: {
              amount: minor(Math.floor((payment.money.amount * (100 + (index % 4) * 2)) / 100)),
              currency: "IDR",
            },
          })),
    );
    const scattered = spec.scatter.map((entry, index) =>
      paymentOn(
        addDays("2026-01-01" as LocalDate, entry.day),
        {
          cadence: "month",
          count: 1,
          last: "2026-01-01" as LocalDate,
          amount: entry.amount,
          zone,
          payee: entry.payee,
          direction: entry.direction,
        },
        index,
      ),
    );
    const rows = [...series, ...scattered];
    const latest = rows.reduce((max, entry) => Math.max(max, entry.occurredAt), 0);
    return { rows, zone, asOf: latest + (1 + spec.lateDays) * 24 * hourMs, keys: spec.keys };
  });

propTest(
  "repeating: the next date is always after the last payment",
  property(mixed, ({ rows, zone, asOf }, cx) => {
    const found = repeatingSeries(rows, empty, { asOf, zone, dismissed: [] });
    cx.collect(found.length === 0 ? "none" : "found");
    for (const series of found) {
      expect(series.nextDate > series.lastDate, `${series.lastDate} -> ${series.nextDate}`).toBe(
        true,
      );
      expect(series.lastDate).toBe(localDate(series.lastPaidAt, zone));
      expect(series.lapsesAfter >= series.nextDate).toBe(true);
    }
  }).cover("found", 30),
);

propTest(
  "repeating: the result does not depend on row order",
  property(mixed, ({ rows, zone, asOf, keys }) => {
    const shuffled = rows
      .map((entry, index) => ({ entry, key: keys[index % keys.length]!, index }))
      .sort((a, b) => a.key - b.key || b.index - a.index)
      .map(({ entry }) => entry);
    const context = { asOf, zone, dismissed: [] };
    expect(repeatingSeries(shuffled, empty, context)).toEqual(
      repeatingSeries(rows, empty, context),
    );
  }),
);

propTest(
  "repeating: rows in categories that stay out of Repeating Payments never appear",
  property(
    mixed,
    gen.tuple(
      gen.constantFrom("plain", "out", "internal", null),
      gen.constantFrom("plain", "out", "internal", null),
      gen.constantFrom("plain", "out", "internal", null),
    ),
    ({ rows, zone, asOf }, assigned) => {
      const lookup = lookupOf(
        [
          category("plain", "spending"),
          { ...category("out", "spending"), inRepeatingPayments: false },
          category("internal", "internal"),
        ],
        [
          ["A", assigned[0]],
          ["B", assigned[1]],
          ["C", assigned[2]],
        ],
      );
      const hidden = new Set(
        rows
          .filter((entry) =>
            ["out", "internal"].includes(assigned["ABC".indexOf(entry.payeeKey)] ?? ""),
          )
          .map((entry) => entry.id),
      );
      const found = repeatingSeries(rows, lookup, { asOf, zone, dismissed: [] });
      for (const series of found) {
        expect(series.rowIds.filter((id) => hidden.has(id))).toEqual([]);
      }
      const visible = rows.filter((entry) => !hidden.has(entry.id));
      expect(found).toEqual(repeatingSeries(visible, lookup, { asOf, zone, dismissed: [] }));
    },
  ),
);

const dayIn = (month: Month, day: number) =>
  `${month}-${String(Math.min(day, daysInMonth(month))).padStart(2, "0")}` as LocalDate;

propTest(
  "repeating: every predicted date of a monthly series falls on the usual day or the month's last day",
  property(
    gen.int({ min: 1, max: 31 }),
    gen.int({ min: 2024, max: 2027 }),
    gen.int({ min: 1, max: 12 }),
    gen.int({ min: 12, max: 15 }),
    gen.constantFrom(...zones),
    (day, year, startMonth, count, zone, cx) => {
      const first = `${year}-${String(startMonth).padStart(2, "0")}` as Month;
      const payments = Array.from({ length: count }, (_, index) =>
        dayIn(shiftMonth(first, index), day),
      );
      const spec: Spec = {
        cadence: "month",
        count,
        last: first as never,
        amount: 1000,
        zone,
        payee: "A",
        direction: "out",
      };
      const rows = payments.map((date, index) => paymentOn(date, spec, index));
      for (let length = 12; length <= count; length++) {
        const lastDate = payments[length - 1]!;
        const found = repeatingSeries(rows.slice(0, length), empty, {
          asOf: dayStart(addDays(lastDate, 1), zone) + 12 * hourMs,
          zone,
          dismissed: [],
        });
        const target = shiftMonth(lastDate.slice(0, 7) as Month, 1);
        cx.collect(Number(dayIn(target, day).slice(8)) < day ? "clamped" : "usual day");
        expect(found.map((series) => series.nextDate)).toEqual([dayIn(target, day)]);
      }
    },
  ).cover("clamped", 3),
);
