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
  parseWrittenDateTime,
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

const written = gen.record({
  date: dateNear,
  hour: gen.int({ min: 0, max: 23 }),
  minute: gen.int({ min: 0, max: 59 }),
  marker: gen.constantFrom(["AM", "PM"], ["am", "pm"], ["a.m.", "p.m."], ["A.M", "P.M"]),
  gap: gen.constantFrom("", " "),
  zone,
});

propTest(
  "calendar: a 12-hour time reads as the same instant as its 24-hour form",
  property(written, ({ date, hour, minute, marker, gap, zone }, cx) => {
    cx.collect(hour % 12 === 0 ? "twelve" : "other hour");
    const mm = String(minute).padStart(2, "0");
    const short = `${hour % 12 || 12}:${mm}${gap}${marker[hour < 12 ? 0 : 1]}`;
    const long = `${String(hour).padStart(2, "0")}:${mm}`;
    const read = (time: string) => parseWrittenDateTime(date, time, { zone, receivedAt: null });
    expect(read(short), short).toBe(read(long));
  }).cover("twelve", 3),
);

propTest(
  "calendar: an hour no 12-hour clock shows is refused",
  property(
    dateNear,
    gen.oneOf(gen.constant(0), gen.int({ min: 13, max: 23 })),
    gen.constantFrom("AM", "PM", " p.m."),
    (date, hour, marker) => {
      const time = `${hour}:30${marker}`;
      expect(parseWrittenDateTime(date, time, { zone: "WIB", receivedAt: null }), time).toBeNull();
    },
  ),
);
