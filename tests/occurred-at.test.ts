// @vitest-environment node
import { expect, test } from "vitest";
import {
  dateWarning,
  draftInput,
  draftUpdateInput,
  parseClockTime,
  parseCsvImport,
  resolveOccurredAt,
} from "../domain/ingestion";

const at = (iso: string) => Date.parse(iso);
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
    name: "Jakarta midnight",
    input: { date: "2026-12-16", time: "00:00", receivedAt: received },
    expected: at("2026-12-15T17:00:00Z"),
  },
  {
    name: "Jakarta 23:59",
    input: { date: "2026-12-16", time: "23:59", receivedAt: received },
    expected: at("2026-12-16T16:59:00Z"),
  },
  {
    name: "received one second after Jakarta midnight counts as that day",
    input: { date: "2026-12-16", receivedAt: at("2026-12-15T17:00:01Z") },
    expected: at("2026-12-15T17:00:01Z"),
  },
  {
    name: "received one second before Jakarta midnight belongs to the day before",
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
])("resolveOccurredAt: $name", ({ input, expected }) => {
  expect(resolveOccurredAt(input)).toBe(expected);
});

test("resolveOccurredAt rejects an impossible date", () => {
  expect(() => resolveOccurredAt({ date: "2026-02-30", receivedAt: received })).toThrow();
});

test("parseClockTime pads, drops seconds and rejects the rest", () => {
  expect(parseClockTime("8:49")).toBe("08:49");
  expect(parseClockTime(" 08:49:12 ")).toBe("08:49");
  expect(parseClockTime("23:59")).toBe("23:59");
  expect(parseClockTime("24:00")).toBeNull();
  expect(parseClockTime("12:5")).toBeNull();
  expect(parseClockTime(null)).toBeNull();
  expect(parseClockTime(undefined)).toBeNull();
});

test("MCP input takes HH:MM and rejects anything else", () => {
  const draft = {
    amountMinor: 100,
    counterparty: "Alfamart",
    occurredDate: "2026-12-16",
  };
  expect(draftInput.parse({ ...draft, occurredTime: "07:00" }).occurredTime).toBe("07:00");
  expect(draftInput.safeParse({ ...draft, occurredTime: "7:00" }).success).toBe(false);
  expect(draftInput.safeParse({ ...draft, occurredTime: "24:00" }).success).toBe(false);
  const update = { id: crypto.randomUUID() };
  expect(draftUpdateInput.parse({ ...update, occurredTime: "19:30" }).occurredTime).toBe("19:30");
  expect(draftUpdateInput.safeParse({ ...update, occurredTime: "jam 7" }).success).toBe(false);
});

const now = at("2026-12-16T10:00:00+07:00");

test.each([
  { name: "today", date: "2026-12-16", days: null },
  { name: "yesterday", date: "2026-12-15", days: null },
  { name: "7 days ago", date: "2026-12-09", days: null },
  { name: "8 days ago", date: "2026-12-08", days: -8 },
  { name: "tomorrow", date: "2026-12-17", days: 1 },
  { name: "a year ago", date: "2025-12-16", days: -365 },
])("dateWarning: $name", ({ date, days }) => {
  const warning = dateWarning(at(`${date}T12:00:00+07:00`), now);
  if (days === null) expect(warning).toBeNull();
  else
    expect(warning).toMatchObject({ occurredDate: date, today: "2026-12-16", daysFromToday: days });
});

test("dateWarning message is Indonesian and ready to forward", () => {
  expect(dateWarning(at("2024-07-18T08:49:00+07:00"), now)).toEqual({
    occurredDate: "2024-07-18",
    today: "2026-12-16",
    daysFromToday: -881,
    message:
      "⚠️ Tanggal transaksi ini 18 Juli 2024, bukan hari ini (16 Desember 2026). Simpan di tanggal itu, atau pakai tanggal hari ini?",
  });
});

test("dateWarning counts Jakarta days, not UTC days", () => {
  // Jakarta midnight falls at 17:00 UTC, so the UTC date lags by a day after 00:00 WIB.
  expect(dateWarning(at("2026-12-08T23:59:00+07:00"), at("2026-12-15T23:30:00+07:00"))).toBeNull();
  expect(
    dateWarning(at("2026-12-08T23:59:00+07:00"), at("2026-12-16T00:30:00+07:00")),
  ).toMatchObject({
    daysFromToday: -8,
  });
});

test("CSV rows keep a time column or a time in the date cell, and fall back to noon", () => {
  const csv = [
    "Tanggal,Jam,Keterangan,Debit",
    "2026-12-16,08:49,Alfamart,10.000",
    "2026-12-16,,Indomaret,20.000",
    "2026-12-15 19:30:12,,Kopi,30.000",
  ].join("\n");
  const { rows } = parseCsvImport(csv);
  expect(rows.map(({ occurredTime }) => occurredTime)).toEqual(["08:49", null, "19:30"]);
  expect(rows.map(({ occurredAt }) => occurredAt)).toEqual([
    at("2026-12-16T08:49:00+07:00"),
    at("2026-12-16T12:00:00+07:00"),
    at("2026-12-15T19:30:00+07:00"),
  ]);
});

test("a Date/Time column is read as the date column only", () => {
  const { mapping, rows } = parseCsvImport(
    "Date/Time,Description,Amount\n2026-12-15 07:05,Warung,15.000",
  );
  expect(mapping?.timeCol).toBeNull();
  expect(rows[0]?.occurredTime).toBe("07:05");
});
