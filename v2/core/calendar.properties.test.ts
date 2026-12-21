import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect } from "vitest";
import {
  addDays,
  addMonths,
  dayEnd,
  dayStart,
  daysBetween,
  daysInMonth,
  isLocalDate,
  isMonth,
  localDate,
  shiftMonth,
} from "./calendar.ts";
import type { LocalDate, Month } from "./model.ts";

const dayMs = 86_400_000;
const zone = gen.constantFrom("WIB", "WITA", "WIT");

const dateNear = gen
  .record({
    year: gen.int({ min: 2023, max: 2029 }),
    month: gen.int({ min: 1, max: 12 }),
    skip: gen.constantFrom(0, 1, 26, 27, 28, 29, 30, 31),
  })
  .map(({ year, month, skip }) =>
    addDays(`${year}-${String(month).padStart(2, "0")}-01` as LocalDate, skip),
  );

const instant = gen
  .record({
    date: dateNear,
    delta: gen.oneOf(gen.int({ min: -2, max: 2 }), gen.int({ min: -dayMs, max: 2 * dayMs })),
    zone,
  })
  .map(({ date, delta, zone }) => ({ t: dayStart(date, zone) + delta, zone }));

propTest(
  "calendar: an instant lies in the day of its local date",
  property(instant, ({ t, zone }, cx) => {
    const date = localDate(t, zone);
    cx.collect(Math.abs(t - dayStart(date, zone)) < 3 ? "at the start" : "elsewhere");
    expect(isLocalDate(date)).toBe(true);
    expect(dayStart(date, zone)).toBeLessThanOrEqual(t);
    expect(t).toBeLessThan(dayEnd(date, zone));
  }),
);

propTest(
  "calendar: an instant just before and just after a local midnight lands on adjacent dates",
  property(dateNear, zone, (date, zone) => {
    const midnight = dayStart(date, zone);
    const before = localDate(midnight - 1, zone);
    const after = localDate(midnight, zone);
    expect(after).toBe(date);
    expect(before).toBe(addDays(date, -1));
    expect(daysBetween(before, after)).toBe(1);
    expect(localDate(dayEnd(date, zone) - 1, zone)).toBe(date);
    expect(localDate(dayEnd(date, zone), zone)).toBe(addDays(date, 1));
  }),
);

const monthShift = gen.oneOf(gen.int({ min: -2, max: 2 }), gen.int({ min: -30, max: 30 }));

propTest(
  "calendar: shifting a date by months clamps to a real date in the shifted month",
  property(dateNear, monthShift, (date, offset, cx) => {
    const shifted = addMonths(date, offset);
    const target = shiftMonth(date.slice(0, 7) as Month, offset);
    cx.collect(Number(date.slice(8)) > daysInMonth(target) ? "clamped" : "kept");
    expect(isLocalDate(shifted), shifted).toBe(true);
    expect(shifted.slice(0, 7)).toBe(target);
    expect(Number(shifted.slice(8))).toBe(Math.min(Number(date.slice(8)), daysInMonth(target)));
  }).cover("clamped", 3),
);

propTest(
  "calendar: shifting a month and back returns the month",
  property(dateNear, monthShift, (date, offset) => {
    const month = date.slice(0, 7) as Month;
    const shifted = shiftMonth(month, offset);
    expect(isMonth(shifted), shifted).toBe(true);
    expect(shiftMonth(shifted, -offset)).toBe(month);
  }),
);

propTest(
  "calendar: moving a date by days leaves the two dates that many days apart",
  property(dateNear, gen.int({ min: -40, max: 40 }), (date, days) => {
    const moved = addDays(date, days);
    expect(isLocalDate(moved)).toBe(true);
    expect(daysBetween(date, moved)).toBe(days);
  }),
);
