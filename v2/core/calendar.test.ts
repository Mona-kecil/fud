import { describe, expect, test } from "vitest";
import {
  addDays,
  addMonths,
  allDates,
  dateOf,
  daysBetween,
  daysInMonth,
  dayEnd,
  dayStart,
  isLocalDate,
  isMonth,
  localDate,
  localMonth,
  monthEnd,
  monthStart,
  writtenPrecision,
  parseClockTime,
  parseWrittenDateTime,
  resolveOccurredAt,
  shiftMonth,
  taxYear,
} from "./calendar.ts";
import type { LocalDate, Month, TimeZone } from "./model.ts";

const at = (iso: string) => Date.parse(iso);
const date = (value: string) => value as LocalDate;
const month = (value: string) => value as Month;

describe("local date, month and tax year", () => {
  test("Jakarta midnight falls at 17:00 UTC", () => {
    expect(localDate(at("2026-12-15T16:59:59Z"), "WIB")).toBe("2026-12-15");
    expect(localDate(at("2026-12-15T17:00:00Z"), "WIB")).toBe("2026-12-16");
  });

  test("each zone turns the day at its own offset", () => {
    const t = at("2026-12-15T16:30:00Z");
    expect(localDate(t, "WIB")).toBe("2026-12-15");
    expect(localDate(t, "WITA")).toBe("2026-12-16");
    expect(localDate(t, "WIT")).toBe("2026-12-16");
    expect(localDate(at("2026-12-15T15:59:59Z"), "WITA")).toBe("2026-12-15");
    expect(localDate(at("2026-12-15T14:59:59Z"), "WIT")).toBe("2026-12-15");
  });

  test("the month follows the local date", () => {
    expect(localMonth(at("2026-09-30T17:00:00Z"), "WIB")).toBe("2026-10");
    expect(localMonth(at("2026-09-30T16:59:59.999Z"), "WIB")).toBe("2026-09");
  });

  test("the tax year is the calendar year in the Owner's zone", () => {
    expect(taxYear(at("2026-12-31T16:59:59Z"), "WIB")).toBe(2026);
    expect(taxYear(at("2026-12-31T17:00:00Z"), "WIB")).toBe(2027);
    expect(taxYear(at("2026-12-31T16:00:00Z"), "WITA")).toBe(2027);
    expect(taxYear(at("2026-12-31T15:59:59Z"), "WITA")).toBe(2026);
    expect(taxYear(at("2026-12-31T15:00:00Z"), "WIT")).toBe(2027);
  });
});

describe("day and month boundaries", () => {
  test("a day runs from local midnight to the next", () => {
    expect(dayStart(date("2026-12-16"), "WIB")).toBe(at("2026-12-15T17:00:00Z"));
    expect(dayEnd(date("2026-12-16"), "WIB")).toBe(at("2026-12-16T17:00:00Z"));
    expect(dayStart(date("2026-12-16"), "WIT")).toBe(at("2026-12-15T15:00:00Z"));
  });

  test("monthEnd uses an exclusive cutoff and caps throughDay at the month's length", () => {
    expect(monthStart(month("2026-10"), "WIB")).toBe(at("2026-10-01T00:00:00+07:00"));
    expect(monthEnd(month("2026-10"), "WIB")).toBe(at("2026-11-01T00:00:00+07:00"));
    expect(monthEnd(month("2026-10"), "WIB", 2)).toBe(at("2026-10-03T00:00:00+07:00"));
    expect(monthEnd(month("2026-02"), "WIB", 31)).toBe(at("2026-03-01T00:00:00+07:00"));
    expect(monthEnd(month("2026-10"), "WITA", 2)).toBe(at("2026-10-03T00:00:00+08:00"));
  });

  test("a month ends at the moment the next one starts, in every zone", () => {
    for (const zone of ["WIB", "WITA", "WIT"] as const) {
      expect(monthEnd(month("2026-12"), zone)).toBe(monthStart(month("2027-01"), zone));
    }
  });

  test("days in a month cover leap years", () => {
    expect(daysInMonth(month("2026-02"))).toBe(28);
    expect(daysInMonth(month("2028-02"))).toBe(29);
    expect(daysInMonth(month("2100-02"))).toBe(28);
    expect(daysInMonth(month("2000-02"))).toBe(29);
    expect(daysInMonth(month("2026-10"))).toBe(31);
    expect(daysInMonth(month("2026-11"))).toBe(30);
  });

  test("a month has a day count that matches its boundaries", () => {
    expect(allDates(month("2028-02")).length).toBe(29);
    expect(allDates(month("2028-02"))[0]).toBe("2028-02-01");
    expect(allDates(month("2028-02")).at(-1)).toBe("2028-02-29");
  });
});

describe("shifting", () => {
  test("a month shifts across year ends", () => {
    expect(shiftMonth(month("2026-01"), -1)).toBe("2025-12");
    expect(shiftMonth(month("2025-12"), 1)).toBe("2026-01");
    expect(shiftMonth(month("2026-10"), -6)).toBe("2026-04");
    expect(shiftMonth(month("2026-10"), 15)).toBe("2028-01");
    expect(shiftMonth(month("2026-10"), 0)).toBe("2026-10");
  });

  test("a date clamps to the end of a shorter month", () => {
    expect(addMonths(date("2026-01-31"), 1)).toBe("2026-02-28");
    expect(addMonths(date("2028-01-31"), 1)).toBe("2028-02-29");
    expect(addMonths(date("2026-03-31"), -1)).toBe("2026-02-28");
    expect(addMonths(date("2026-10-31"), 1)).toBe("2026-11-30");
    expect(addMonths(date("2026-12-15"), 1)).toBe("2027-01-15");
    expect(addMonths(date("2026-05-31"), 12)).toBe("2027-05-31");
  });

  test("a date moves by days across month and year ends", () => {
    expect(addDays(date("2026-12-31"), 1)).toBe("2027-01-01");
    expect(addDays(date("2028-02-28"), 1)).toBe("2028-02-29");
    expect(addDays(date("2028-03-01"), -1)).toBe("2028-02-29");
  });

  test("local days count apart from UTC days", () => {
    const early = localDate(at("2026-12-08T23:59:00+07:00"), "WIB");
    expect(daysBetween(early, localDate(at("2026-12-15T23:30:00+07:00"), "WIB"))).toBe(7);
    expect(daysBetween(early, localDate(at("2026-12-16T00:30:00+07:00"), "WIB"))).toBe(8);
    expect(daysBetween(date("2026-12-16"), date("2026-12-15"))).toBe(-1);
  });
});

describe("validation", () => {
  test("months reject malformed values", () => {
    expect(["2026-10", "2026-01", "2026-12"].every(isMonth)).toBe(true);
    expect(["bad", "2026-13", "2026-00", "2026-1", "2026-10-01", ""].some(isMonth)).toBe(false);
  });

  test("dates reject impossible days", () => {
    expect(isLocalDate("2028-02-29")).toBe(true);
    expect(isLocalDate("2026-02-29")).toBe(false);
    expect(isLocalDate("2026-02-30")).toBe(false);
    expect(isLocalDate("2026-13-01")).toBe(false);
    expect(isLocalDate("2026-4-01")).toBe(false);
    expect(dateOf("2026-12-16")).toBe("2026-12-16");
    expect(dateOf("2026-02-30")).toBeNull();
  });
});

describe("clock time", () => {
  test("parseClockTime pads, drops seconds and rejects the rest", () => {
    expect(parseClockTime("8:49")).toBe("08:49");
    expect(parseClockTime(" 08:49:12 ")).toBe("08:49");
    expect(parseClockTime("23:59")).toBe("23:59");
    expect(parseClockTime("24:00")).toBeNull();
    expect(parseClockTime("12:5")).toBeNull();
    expect(parseClockTime("12:60")).toBeNull();
    expect(parseClockTime(null)).toBeNull();
    expect(parseClockTime(undefined)).toBeNull();
  });
});

describe("resolveOccurredAt", () => {
  const received = at("2026-12-16T10:23:45+07:00");

  test.each([
    {
      name: "receipt time on a past date",
      input: { date: "2024-07-18", time: "08:49", receivedAt: received },
      expected: at("2024-07-18T08:49:00+07:00"),
    },
    {
      name: "stated time today",
      input: { date: "2026-12-16", time: "07:00", receivedAt: received },
      expected: at("2026-12-16T07:00:00+07:00"),
    },
    {
      name: "no time today takes the received time",
      input: { date: "2026-12-16", time: null, receivedAt: received },
      expected: received,
    },
    {
      name: "no time on a past day takes noon",
      input: { date: "2026-12-10", receivedAt: received },
      expected: at("2026-12-10T12:00:00+07:00"),
    },
    {
      name: "no time on a future day takes noon",
      input: { date: "2026-12-20", time: null, receivedAt: received },
      expected: at("2026-12-20T12:00:00+07:00"),
    },
    {
      name: "local midnight",
      input: { date: "2026-12-16", time: "00:00", receivedAt: received },
      expected: at("2026-12-15T17:00:00Z"),
    },
    {
      name: "local 23:59",
      input: { date: "2026-12-16", time: "23:59", receivedAt: received },
      expected: at("2026-12-16T16:59:00Z"),
    },
    {
      name: "received one second after local midnight counts as that day",
      input: { date: "2026-12-16", receivedAt: at("2026-12-15T17:00:01Z") },
      expected: at("2026-12-15T17:00:01Z"),
    },
    {
      name: "received one second before local midnight belongs to the day before",
      input: { date: "2026-12-16", receivedAt: at("2026-12-15T16:59:59Z") },
      expected: at("2026-12-16T12:00:00+07:00"),
    },
    {
      name: "a row that is never now takes noon even today",
      input: { date: "2026-12-16", time: null, receivedAt: null },
      expected: at("2026-12-16T12:00:00+07:00"),
    },
    {
      name: "a row that is never now keeps its time",
      input: { date: "2026-12-16", time: "09:05", receivedAt: null },
      expected: at("2026-12-16T09:05:00+07:00"),
    },
    {
      name: "one-digit hour",
      input: { date: "2026-12-16", time: "8:49", receivedAt: received },
      expected: at("2026-12-16T08:49:00+07:00"),
    },
    ...["24:00", "12:60", "7pm", "jam 7", ""].map((time) => ({
      name: `invalid time "${time}" counts as none (today)`,
      input: { date: "2026-12-16", time, receivedAt: received },
      expected: received,
    })),
    {
      name: "invalid time counts as none (past day)",
      input: { date: "2024-07-18", time: "25:00", receivedAt: received },
      expected: at("2024-07-18T12:00:00+07:00"),
    },
  ])("WIB: $name", ({ input, expected }) => {
    expect(resolveOccurredAt({ ...input, date: date(input.date), zone: "WIB" })).toBe(expected);
  });

  test("the zone sets the day and the clock", () => {
    const wita = at("2026-12-16T10:23:45+08:00");
    expect(
      resolveOccurredAt({
        date: date("2026-12-16"),
        time: "07:00",
        receivedAt: wita,
        zone: "WITA",
      }),
    ).toBe(at("2026-12-16T07:00:00+08:00"));
    expect(resolveOccurredAt({ date: date("2026-12-16"), receivedAt: wita, zone: "WITA" })).toBe(
      wita,
    );
    expect(resolveOccurredAt({ date: date("2026-12-10"), receivedAt: wita, zone: "WIT" })).toBe(
      at("2026-12-10T12:00:00+09:00"),
    );
  });
});

describe("parseWrittenDateTime", () => {
  type Options = { zone: TimeZone; receivedAt: number | null };
  const options: Options = { zone: "WIB", receivedAt: null };
  const parse = (dateText: string | null, timeText: string | null, over: Partial<Options> = {}) =>
    parseWrittenDateTime(dateText, timeText, { ...options, ...over });

  test.each([
    ["03 Sep 2025", "08:09:10", "2025-09-03T08:09:10+07:00"],
    ["03 Mei 2025", "08:09:10", "2025-05-03T08:09:10+07:00"],
    ["17 Agustus 2025", null, "2025-08-17T12:00:00+07:00"],
    ["04-09-2025", "08:12:13 WIB", "2025-09-04T08:12:13+07:00"],
    ["18 Oktober 2026", "12:06:55 WIB", "2026-10-18T12:06:55+07:00"],
    ["02 Oct 26", "12:30 +0700", "2026-10-02T12:30:00+07:00"],
    ["14 February 2023 at", "00.12.34 GMT+7", "2023-02-14T00:12:34+07:00"],
    ["2026-10-18T05:01:00Z", null, "2026-10-18T05:01:00Z"],
    ["2026-10-18", "12:00 WITA", "2026-10-18T12:00:00+08:00"],
    ["October 18, 2026", "21:30 -05:00", "2026-10-18T21:30:00-05:00"],
    ["18/10/2026", "07:05", "2026-10-18T07:05:00+07:00"],
    ["1 Januari 2026", "00:00", "2026-01-01T00:00:00+07:00"],
    ["31 Des 2026", "23:59:59", "2026-12-31T23:59:59+07:00"],
    ["15 Nop 2026", "10:00", "2026-11-15T10:00:00+07:00"],
    ["5 Sept 2026", "10:00", "2026-09-05T10:00:00+07:00"],
    ["5 Agt 2026", "10:00", "2026-08-05T10:00:00+07:00"],
    ["Sep 3rd, 2025", "08:09", "2025-09-03T08:09:00+07:00"],
  ])("%s %s", (dateText, timeText, iso) => {
    expect(parse(dateText, timeText)).toBe(at(iso));
  });

  test("a time without a zone follows the Owner's zone", () => {
    expect(parse("03 Sep 2025", "08:09:10", { zone: "WITA" })).toBe(
      at("2025-09-03T08:09:10+08:00"),
    );
    expect(parse("03 Sep 2025", "08:09:10", { zone: "WIT" })).toBe(at("2025-09-03T08:09:10+09:00"));
    expect(parse("03 Sep 2025", "08:09:10 WIB", { zone: "WIT" })).toBe(
      at("2025-09-03T08:09:10+07:00"),
    );
  });

  test("a time past midnight keeps the local day", () => {
    const t = parse("14 February 2023", "00.12.34 GMT+7");
    expect(t).not.toBeNull();
    expect(localDate(t!, "WIB")).toBe("2023-02-14");
  });

  test("a date with no time on the received day takes the received time", () => {
    const received = at("2025-09-03T08:10:00+07:00");
    expect(parse("03 Sep 2025", null, { receivedAt: received })).toBe(received);
    expect(parse("02 Sep 2025", null, { receivedAt: received })).toBe(
      at("2025-09-02T12:00:00+07:00"),
    );
  });

  test("relative days follow the received time", () => {
    const received = at("2026-12-21T09:00:00+07:00");
    const relative = { receivedAt: received };
    expect(parse("hari ini", null, relative)).toBe(received);
    expect(parse("Hari ini", null, relative)).toBe(received);
    expect(parse("today", null, relative)).toBe(received);
    expect(parse("tadi", null, relative)).toBe(received);
    expect(parse("kemarin", null, relative)).toBe(at("2026-12-20T12:00:00+07:00"));
    expect(parse("yesterday", null, relative)).toBe(at("2026-12-20T12:00:00+07:00"));
    expect(parse("kemarin", "08:30", relative)).toBe(at("2026-12-20T08:30:00+07:00"));
    expect(parse("hari ini", "07:00", relative)).toBe(at("2026-12-21T07:00:00+07:00"));
  });

  test("kemarin just after local midnight is the day before the local day", () => {
    const received = at("2026-12-20T17:00:01Z");
    expect(parse("kemarin", "23:00", { receivedAt: received })).toBe(
      at("2026-12-20T23:00:00+07:00"),
    );
  });

  test("a relative day with no received time is unreadable", () => {
    expect(parse("kemarin", null)).toBeNull();
  });

  test("no readable day returns null", () => {
    expect(parse("someday", null)).toBeNull();
    expect(parse(null, "08:00")).toBeNull();
    expect(parse("", null)).toBeNull();
  });

  test("an impossible day returns null", () => {
    expect(parse("30 Feb 2026", null)).toBeNull();
    expect(parse("31 Apr 2026", null)).toBeNull();
    expect(parse("29 Feb 2028", null)).toBe(at("2028-02-29T12:00:00+07:00"));
    expect(parse("32 Jan 2026", null)).toBeNull();
  });

  test("an impossible clock time returns null", () => {
    expect(parse("03 Sep 2025", "24:00")).toBeNull();
    expect(parse("03 Sep 2025", "12:60")).toBeNull();
  });

  test("a word that only starts like a month is no month", () => {
    expect(parse("03 Marketing 2025", null)).toBeNull();
    expect(parse("03 Juno 2025", null)).toBeNull();
  });
});

describe("12-hour times", () => {
  const parse = (timeText: string, dateText = "02 October 2026") =>
    parseWrittenDateTime(dateText, timeText, { zone: "WIB", receivedAt: null });

  test.each([
    ["1:30 PM", "13:30"],
    ["1:30PM", "13:30"],
    ["1:30 p.m.", "13:30"],
    ["1:30p.m.", "13:30"],
    ["1:30 pm", "13:30"],
    ["01:30:00 Pm", "13:30"],
    ["1.30 PM", "13:30"],
    ["01.30.00 PM", "13:30"],
    ["12:30PM", "12:30"],
    ["12:30 AM", "00:30"],
    ["12:00 a.m.", "00:00"],
    ["11:59 PM", "23:59"],
    ["1:30:00.500 PM", "13:30"],
    ["1:30:00,500 PM", "13:30"],
    ["13:30:00.500", "13:30"],
    ["14.30 WIB", "14:30"],
    ["Pukul 14.30", "14:30"],
    ["7 PM", "19:00"],
    ["08:09-08:15", "08:09"],
    ["08:00-09:00", "08:00"],
    ["14.30-15.00", "14:30"],
    ["14.30 - 15.00 WIB", "14:30"],
    ["08:09:00-08:15:00", "08:09"],
    ["1:00-2:00 PM", "13:00"],
    ["11:00-1:00 PM", "11:00"],
    ["1:00 PM - 2:00 PM", "13:00"],
    ["13:30 +15:00", "13:30"],
    ["12 a.m.", "00:00"],
    ["1:30 AM", "01:30"],
  ])("%s is %s", (written, clock) => {
    expect(parse(written)).toBe(at(`2026-10-02T${clock}:00+07:00`));
  });

  test.each([
    ["03/09/2025,14.30", null],
    ["03/09/2025-14:30", null],
    ["2026-10-02", "14.30."],
  ])("a time may hang on its date: %s %s", (dateText, timeText) => {
    const day = dateText.startsWith("03") ? "2025-09-03" : "2026-10-02";
    expect(parseWrittenDateTime(dateText, timeText, { zone: "WIB", receivedAt: null })).toBe(
      at(`${day}T14:30:00+07:00`),
    );
  });

  test.each([
    ["2025/09/03", "14:30", "2025-09-03T14:30:00+07:00"],
    ["2025.09.03", "14:30", "2025-09-03T14:30:00+07:00"],
    ["2025-9-3", "14:30", "2025-09-03T14:30:00+07:00"],
    ["2026-10-02", "01:30:00,500 PM", "2026-10-02T13:30:00+07:00"],
    ["2025-09-03 08:09-08:15", null, "2025-09-03T08:09:00+07:00"],
    ["2025-09-03", "13:30:00 -07:00", "2025-09-03T13:30:00-07:00"],
    ["2025-09-03", "13:30 wit", "2025-09-03T13:30:00+09:00"],
    ["2025-09-03", "05:01 utc", "2025-09-03T05:01:00Z"],
  ])("%s %s is %s", (dateText, timeText, instant) => {
    expect(parseWrittenDateTime(dateText, timeText, { zone: "WIB", receivedAt: null })).toBe(at(instant));
  });

  test("the marker reads before a zone, and after an ISO date", () => {
    expect(parse("1:30 PM WITA")).toBe(at("2026-10-02T13:30:00+08:00"));
    expect(parse("1:30 PM", "2026-10-02")).toBe(at("2026-10-02T13:30:00+07:00"));
    expect(parse("1:30 PM", "kemarin")).toBeNull();
    expect(
      parseWrittenDateTime("kemarin", "1:30 PM", { zone: "WIB", receivedAt: at("2026-10-02T09:00:00+07:00") }),
    ).toBe(at("2026-10-01T13:30:00+07:00"));
  });

  test.each(["13:30 PM", "0:30 PM", "00:30 AM", "24:00 AM"])("%s is no time", (written) => {
    expect(parse(written)).toBeNull();
    expect(parse(written, "2026-10-02")).toBeNull();
  });

  test("a word that only starts like a marker is not one", () => {
    expect(parse("1:30 amanah")).toBe(at("2026-10-02T01:30:00+07:00"));
    expect(parse("1:30 PMK")).toBe(at("2026-10-02T01:30:00+07:00"));
  });
});

test.each([
  ["10 Jun 2026", null, "day"],
  ["kemarin", null, "day"],
  ["10.06.2026", null, "day"],
  ["10 Jun 2026", "12:00 WIB", "minute"],
  ["10 Jun 2026 12:00", null, "minute"],
  ["2026-06-10T12:00:00Z", null, "second"],
  ["10 Jun 2026 12:00:05", null, "second"],
  ["10.06.2026", "14.30.00", "second"],
  ["hari ini", "7 PM", "minute"],
  ["hari ini 07:00:09", null, "second"],
  [null, "12:00", null],
  [null, null, null],
  ["soon", null, null],
] as const)("writtenPrecision(%s, %s) is %s", (dateText, timeText, expected) => {
  expect(writtenPrecision(dateText, timeText)).toBe(expected);
});
