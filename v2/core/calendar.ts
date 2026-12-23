import { Schema } from "effect";
import { LocalDate, Month, type TimeZone } from "./model.ts";

const minuteMs = 60_000;
const hourMs = 3_600_000;
const dayMs = 86_400_000;

const offsetMinutes: Record<TimeZone, number> = { WIB: 7 * 60, WITA: 8 * 60, WIT: 9 * 60 };
const writtenZones: Record<string, number> = {
  WIB: 7 * 60,
  WITA: 8 * 60,
  WIT: 9 * 60,
  Z: 0,
  UTC: 0,
  GMT: 0,
};

export const isLocalDate = Schema.is(LocalDate);
export const isMonth = Schema.is(Month);

export const dateOf = (value: string): LocalDate | null => (isLocalDate(value) ? value : null);

const pad = (value: number, width = 2) => String(value).padStart(width, "0");
const asDate = (year: number, month: number, day: number) =>
  `${pad(year, 4)}-${pad(month)}-${pad(day)}` as LocalDate;
const asMonth = (year: number, month: number) => `${pad(year, 4)}-${pad(month)}` as Month;
const partsOf = (date: string) =>
  [Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8, 10))] as const;

export function localDate(t: number, zone: TimeZone): LocalDate {
  return new Date(t + offsetMinutes[zone] * minuteMs).toISOString().slice(0, 10) as LocalDate;
}

export function localMonth(t: number, zone: TimeZone): Month {
  return new Date(t + offsetMinutes[zone] * minuteMs).toISOString().slice(0, 7) as Month;
}

export const taxYear = (t: number, zone: TimeZone) => Number(localDate(t, zone).slice(0, 4));

export function dayStart(date: LocalDate, zone: TimeZone): number {
  const [year, month, day] = partsOf(date);
  return Date.UTC(year, month - 1, day) - offsetMinutes[zone] * minuteMs;
}

export const dayEnd = (date: LocalDate, zone: TimeZone) => dayStart(date, zone) + dayMs;

export function monthStart(month: Month, zone: TimeZone): number {
  const [year, number] = partsOf(`${month}-01`);
  return Date.UTC(year, number - 1, 1) - offsetMinutes[zone] * minuteMs;
}

export function monthEnd(month: Month, zone: TimeZone, throughDay?: number): number {
  const [year, number] = partsOf(`${month}-01`);
  const end = Date.UTC(year, number, 1) - offsetMinutes[zone] * minuteMs;
  return throughDay === undefined
    ? end
    : Math.min(end, monthStart(month, zone) + throughDay * dayMs);
}

export function daysInMonth(month: Month): number {
  const [year, number] = partsOf(`${month}-01`);
  return new Date(Date.UTC(year, number, 0)).getUTCDate();
}

export function shiftMonth(month: Month, offset: number): Month {
  const [year, number] = partsOf(`${month}-01`);
  const index = year * 12 + (number - 1) + offset;
  return asMonth(Math.floor(index / 12), (((index % 12) + 12) % 12) + 1);
}

export function addMonths(date: LocalDate, offset: number): LocalDate {
  const [, , day] = partsOf(date);
  const month = shiftMonth(date.slice(0, 7) as Month, offset);
  return `${month}-${pad(Math.min(day, daysInMonth(month)))}` as LocalDate;
}

export function addDays(date: LocalDate, offset: number): LocalDate {
  const [year, month, day] = partsOf(date);
  return new Date(Date.UTC(year, month - 1, day + offset)).toISOString().slice(0, 10) as LocalDate;
}

export function daysBetween(from: LocalDate, to: LocalDate): number {
  const [fromYear, fromMonth, fromDay] = partsOf(from);
  const [toYear, toMonth, toDay] = partsOf(to);
  return Math.round(
    (Date.UTC(toYear, toMonth - 1, toDay) - Date.UTC(fromYear, fromMonth - 1, fromDay)) / dayMs,
  );
}

export function allDates(month: Month): LocalDate[] {
  return Array.from(
    { length: daysInMonth(month) },
    (_, index) => `${month}-${pad(index + 1)}` as LocalDate,
  );
}

export function parseClockTime(raw: string | null | undefined): string | null {
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(raw?.trim() ?? "");
  if (!match) return null;
  const [hour, minute] = [Number(match[1]), Number(match[2])];
  if (hour > 23 || minute > 59) return null;
  return `${pad(hour)}:${match[2]}`;
}

export function resolveOccurredAt(input: {
  date: LocalDate;
  time?: string | null;
  receivedAt: number | null;
  zone: TimeZone;
}): number {
  const start = dayStart(input.date, input.zone);
  const time = parseClockTime(input.time);
  if (time) return start + Number(time.slice(0, 2)) * hourMs + Number(time.slice(3)) * minuteMs;
  if (input.receivedAt !== null && localDate(input.receivedAt, input.zone) === input.date)
    return input.receivedAt;
  return start + 12 * hourMs;
}

const monthNames = [
  "januari january",
  "februari february",
  "maret march",
  "april",
  "mei may",
  "juni june",
  "juli july",
  "agustus august",
  "september",
  "oktober october",
  "november nopember",
  "desember december",
].map((names) => names.split(" "));
const monthAbbreviations: Record<string, number> = { agt: 8 };

function monthOf(word: string): number | null {
  const lower = word.toLowerCase();
  if (lower.length < 3) return null;
  const abbreviated = monthAbbreviations[lower];
  if (abbreviated) return abbreviated;
  const index = monthNames.findIndex((names) => names.some((name) => name.startsWith(lower)));
  return index === -1 ? null : index + 1;
}

const fullYear = (digits: string) => (digits.length === 2 ? 2000 + Number(digits) : Number(digits));

type Day = { year: number; month: number; day: number; start: number; end: number };

function findDay(text: string): Day | null {
  const found = (match: RegExpExecArray, year: number, month: number, day: number): Day | null =>
    month >= 1 && month <= 12 && day >= 1 && day <= 31
      ? { year, month, day, start: match.index, end: match.index + match[0].length }
      : null;
  const yearFirst = /\b(\d{4})([-/.])(\d{1,2})\2(\d{1,2})\b/.exec(text);
  if (yearFirst)
    return found(yearFirst, Number(yearFirst[1]), Number(yearFirst[3]), Number(yearFirst[4]));
  for (const match of text.matchAll(
    /\b(\d{1,2})[ \-/.]+([A-Za-z]{3,9})\.?[ \-/.,]+(\d{4}|\d{2})\b/g,
  )) {
    const month = monthOf(match[2]!);
    if (month) return found(match, fullYear(match[3]!), month, Number(match[1]));
  }
  for (const match of text.matchAll(
    /\b([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})\b/g,
  )) {
    const month = monthOf(match[1]!);
    if (month) return found(match, Number(match[3]), month, Number(match[2]));
  }
  const numeric = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/.exec(text);
  return numeric
    ? found(numeric, fullYear(numeric[3]!), Number(numeric[2]), Number(numeric[1]))
    : null;
}

type Clock = { hour: number; minute: number; second: number; seconded: boolean };

/** `am`, `PM` or `p.m.`, with or without a space before it. */
const meridiem = /^\s*([ap])\.?\s?m\b\.?/i;

/** The 24-hour reading of an hour and the text after its time. No 12-hour clock shows 0 or 13. */
function readHour(hour: number, after: string): { hour: number; rest: string } {
  const marker = meridiem.exec(after);
  if (!marker) return { hour, rest: after };
  const half = marker[1]!.toLowerCase() === "p" ? 12 : 0;
  return {
    hour: hour >= 1 && hour <= 12 ? (hour % 12) + half : 24,
    rest: after.slice(marker[0].length),
  };
}

const clockTime = "\\d{1,2}[:.]\\d\\d(?:[:.]\\d\\d(?:[.,]\\d+)?)?";
const half = "(?: ?[ap]\\.? ?m\\b\\.?)?";
const timeRange = new RegExp(
  `(?<![\\d:.])(${clockTime})(${half})( ?[-\\u2012-\\u2015] ?)(${clockTime})(${half})(?![\\d:])`,
  "i",
);
// `13:30 -07:00` and `13:30:00-07:00` name an offset, not a range.
const withSeconds = /[:.]\d\d[:.]\d\d/;
const negativeOffset = /^(?:0\d|1[0-4]):(?:00|30|45)$/;

/** The text with a range of times cut to its first, which takes the AM or PM of the last. */
function firstOfRange(text: string): string {
  return text.replace(
    timeRange,
    (whole, start: string, startHalf: string, dash: string, end: string, endHalf: string) => {
      const attached = dash === " -" || (dash === "-" && withSeconds.test(start));
      if (attached && negativeOffset.test(end) && !endHalf) return whole;
      if (startHalf || !endHalf) return start + startHalf;
      // `11:00-1:00 PM` starts in the morning.
      const later = parseInt(start, 10) % 12 > parseInt(end, 10) % 12;
      const other = (letter: string) => (letter.toLowerCase() === "p" ? "a" : "p");
      return start + (later ? endHalf.replace(/[ap]/i, other) : endHalf);
    },
  );
}

function takeClock(text: string): { clock: Clock | null; rest: string } {
  // The dates are gone, so what is left was copied as a time: `14.30 WIB`, `7 PM`.
  const colon = /(?<!\d)(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?/.exec(text);
  const other =
    /(?<![\d.:]|\d,)(\d{1,2})(?:\.(\d{2})(?:\.(\d{2}))?(?![.,]?\d)|(?=\s*[ap]\.?\s?m\b))/i.exec(
      text,
    );
  const time = colon && other ? (other.index < colon.index ? other : colon) : (colon ?? other);
  if (!time) return { clock: null, rest: text };
  const { hour, rest } = readHour(Number(time[1]), text.slice(time.index + time[0].length));
  return {
    clock: {
      hour,
      minute: Number(time[2] ?? 0),
      second: Number(time[3] ?? 0),
      seconded: time[3] !== undefined,
    },
    rest: `${text.slice(0, time.index)} ${rest}`,
  };
}

/** No zone on earth is further than this from UTC. */
const widestOffset = 14 * 60;

function writtenOffset(rest: string): number | null {
  const numeric = /(?:^|[^\d])([+-])(\d{1,2})(?::?(\d{2}))?(?!\d)/.exec(rest);
  const minutes = numeric ? Number(numeric[2]) * 60 + Number(numeric[3] ?? 0) : null;
  if (minutes !== null && minutes <= widestOffset) return numeric![1] === "-" ? -minutes : minutes;
  const word = /\b(WITA|WIB|WIT|UTC|GMT|Z)\b/i.exec(rest)?.[1];
  return word === undefined ? null : writtenZones[word.toUpperCase()]!;
}

type Written = { date: LocalDate; clock: Clock | null; offset: number | null };

function readWritten(
  dateText: string | null | undefined,
  timeText: string | null | undefined,
): Written | null {
  const joined = firstOfRange([dateText, timeText].filter(Boolean).join(" "));
  const iso =
    /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:[.,]\d+)?\s*(Z|[+-]\d{2}:?\d{2})?/.exec(
      joined,
    );
  if (iso) {
    const date = dateOf(`${iso[1]}-${iso[2]}-${iso[3]}`);
    if (!date) return null;
    const { hour, rest: after } = readHour(
      Number(iso[4]),
      joined.slice(iso.index + iso[0].length),
    );
    const rest = `${joined.slice(0, iso.index)} ${iso[7] ?? ""} ${after}`;
    return {
      date,
      clock: {
        hour,
        minute: Number(iso[5]),
        second: Number(iso[6] ?? 0),
        seconded: iso[6] !== undefined,
      },
      offset: writtenOffset(rest),
    };
  }
  const day = findDay(joined);
  if (!day) return null;
  const date = dateOf(asDate(day.year, day.month, day.day));
  if (!date) return null;
  const { clock, rest } = takeClock(`${joined.slice(0, day.start)} ${joined.slice(day.end)}`);
  return { date, clock, offset: writtenOffset(rest) };
}

function relativeOffset(text: string): number | null {
  if (/\b(hari ini|tadi|today)\b/i.test(text)) return 0;
  if (/\b(kemarin|yesterday)\b/i.test(text)) return -1;
  return null;
}

/** How finely the text writes an instant. Null when it names no day. */
export function writtenPrecision(
  dateText: string | null | undefined,
  timeText: string | null | undefined,
): "day" | "minute" | "second" | null {
  if (!dateText) return null;
  const joined = firstOfRange([dateText, timeText].filter(Boolean).join(" "));
  const written =
    readWritten(dateText, timeText) ??
    (relativeOffset(joined) === null ? null : takeClock(joined));
  if (!written) return null;
  if (!written.clock) return "day";
  return written.clock.seconded ? "second" : "minute";
}

export function parseWrittenDateTime(
  dateText: string | null | undefined,
  timeText: string | null | undefined,
  options: { zone: TimeZone; receivedAt: number | null },
): number | null {
  const { zone, receivedAt } = options;
  let written = readWritten(dateText, timeText);
  if (!written) {
    const joined = firstOfRange([dateText, timeText].filter(Boolean).join(" "));
    const days = relativeOffset(joined);
    if (days === null || receivedAt === null) return null;
    const { clock, rest } = takeClock(joined);
    written = {
      date: addDays(localDate(receivedAt, zone), days),
      clock,
      offset: writtenOffset(rest),
    };
  }
  const { date, clock, offset } = written;
  if (!clock) return resolveOccurredAt({ date, receivedAt, zone });
  if (clock.hour > 23 || clock.minute > 59 || clock.second > 59) return null;
  const [year, month, day] = partsOf(date);
  const minutes = offset ?? offsetMinutes[zone];
  return (
    Date.UTC(year, month - 1, day, clock.hour, clock.minute, clock.second) - minutes * minuteMs
  );
}
