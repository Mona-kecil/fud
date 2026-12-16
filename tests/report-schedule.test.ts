import { expect, test } from "vitest";
import { latestDueThrough } from "../domain/reportSchedule";

const wib = (date: string, time: string) => Date.parse(`${date}T${time}:00+07:00`);

test.each([
  // 2026-09-14 is a Monday.
  ["weekly", "2026-09-14", "07:59", "2026-09-06"],
  ["weekly", "2026-09-14", "08:00", "2026-09-13"],
  ["weekly", "2026-09-14", "23:59", "2026-09-13"],
  ["weekly", "2026-09-15", "12:00", "2026-09-13"],
  ["weekly", "2026-09-20", "23:59", "2026-09-13"],
  ["weekly", "2026-09-21", "07:59", "2026-09-13"],
  ["weekly", "2026-09-21", "08:00", "2026-09-20"],
  // Monday in UTC is still Sunday evening in Jakarta before 07:00 UTC+7 rolls over.
  ["weekly", "2026-09-13", "23:30", "2026-09-06"],
  // Week crossing a year boundary: Monday 2026-12-28 covers 12-21 to 12-27.
  ["weekly", "2026-12-28", "08:00", "2026-12-27"],
  ["weekly", "2027-01-04", "08:00", "2027-01-03"],
  // Bi-weekly parity counts from Monday 2026-01-05.
  ["biweekly", "2026-01-05", "08:00", "2026-01-04"],
  ["biweekly", "2026-01-12", "08:00", "2026-01-04"],
  ["biweekly", "2026-01-19", "07:59", "2026-01-04"],
  ["biweekly", "2026-01-19", "08:00", "2026-01-18"],
  ["biweekly", "2026-01-26", "12:00", "2026-01-18"],
  ["biweekly", "2026-09-14", "08:00", "2026-09-13"],
  ["biweekly", "2026-09-21", "08:00", "2026-09-13"],
  ["biweekly", "2026-09-28", "08:00", "2026-09-27"],
  // Before the epoch the parity continues backwards.
  ["biweekly", "2025-12-29", "08:00", "2025-12-21"],
  ["biweekly", "2025-12-22", "08:00", "2025-12-21"],
  // Monthly.
  ["monthly", "2026-02-01", "07:59", "2025-12-31"],
  ["monthly", "2026-02-01", "08:00", "2026-01-31"],
  ["monthly", "2026-01-31", "23:59", "2025-12-31"],
  ["monthly", "2026-01-01", "07:59", "2025-11-30"],
  ["monthly", "2026-01-01", "08:00", "2025-12-31"],
  ["monthly", "2026-03-01", "08:00", "2026-02-28"],
  ["monthly", "2028-03-01", "07:59", "2028-01-31"],
  ["monthly", "2028-03-01", "08:00", "2028-02-29"],
  ["monthly", "2026-09-15", "12:00", "2026-08-31"],
] as const)("%s at %s %s WIB is due through %s", (period, date, time, expected) => {
  expect(latestDueThrough(period, wib(date, time))).toBe(expected);
});

test("a due report moves only at 08:00 Jakarta", () => {
  const monday = wib("2026-09-14", "08:00");
  expect(latestDueThrough("weekly", monday - 1)).toBe("2026-09-06");
  expect(latestDueThrough("weekly", monday)).toBe("2026-09-13");
});
