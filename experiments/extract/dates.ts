const months: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, mei: 5, may: 5, jun: 6, jul: 7,
  agu: 8, agt: 8, aug: 8, sep: 9, okt: 10, oct: 10, nov: 11, nop: 11, des: 12, dec: 12,
};
const zones: Record<string, number> = { WIB: 7, WITA: 8, WIT: 9, Z: 0, UTC: 0, GMT: 0 };
const JAKARTA_MINUTES = 7 * 60;
const NOON_HOUR = 12;
const colonTime = /(?<!\d)(\d{1,2}):(\d{2})(?::(\d{2}))?/;
const dottedTime = /(?<!\d)(\d{1,2})\.(\d{2})\.(\d{2})(?!\d)/;

const year = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

type Day = { y: number; m: number; d: number; start: number; end: number };

function findDay(text: string): Day | null {
  const found = (match: RegExpExecArray, y: number, m: number, d: number): Day | null =>
    m >= 1 && m <= 12 && d >= 1 && d <= 31
      ? { y, m, d, start: match.index, end: match.index + match[0].length }
      : null;
  let match = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  if (match) return found(match, Number(match[1]), Number(match[2]), Number(match[3]));
  match = /\b(\d{1,2})[ \-/.]+([A-Za-z]{3,9})\.?[ \-/.,]+(\d{4}|\d{2})\b/.exec(text);
  const named = match && months[match[2].slice(0, 3).toLowerCase()];
  if (match && named) return found(match, year(match[3]), named, Number(match[1]));
  match = /\b([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})\b/.exec(text);
  const first = match && months[match[1].slice(0, 3).toLowerCase()];
  if (match && first) return found(match, Number(match[3]), first, Number(match[2]));
  match = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/.exec(text);
  if (match) return found(match, year(match[3]), Number(match[2]), Number(match[1]));
  return null;
}

export function parseDateTime(dateText: string | null | undefined, timeText?: string | null): number | null {
  let rest = [dateText, timeText].filter(Boolean).join(" ");
  const iso = /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?/.exec(rest);
  let y: number, m: number, d: number;
  let hour = NOON_HOUR, minute = 0, second = 0;
  if (iso) {
    [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    [hour, minute, second] = [Number(iso[4]), Number(iso[5]), Number(iso[6] ?? 0)];
    rest = rest.slice(0, iso.index) + " " + (iso[7] ?? "") + " " + rest.slice(iso.index + iso[0].length);
  } else {
    const day = findDay(rest);
    if (!day) return null;
    ({ y, m, d } = day);
    rest = rest.slice(0, day.start) + " " + rest.slice(day.end);
    const colon = colonTime.exec(rest);
    const dotted = dottedTime.exec(rest);
    const time = colon && dotted ? (dotted.index < colon.index ? dotted : colon) : (colon ?? dotted);
    if (time) {
      hour = Number(time[1]);
      minute = Number(time[2]);
      second = Number(time[3] ?? 0);
      rest = rest.slice(0, time.index) + " " + rest.slice(time.index + time[0].length);
    }
  }
  if (hour > 23 || minute > 59 || second > 59) return null;
  let offsetMinutes = JAKARTA_MINUTES;
  const zone = /\b(WITA|WIB|WIT|UTC|GMT|Z)\b/.exec(rest)?.[1];
  const numeric = /(?:^|[^\d])([+-])(\d{1,2})(?::?(\d{2}))?(?!\d)/.exec(rest);
  if (numeric) offsetMinutes = (numeric[1] === "-" ? -1 : 1) * (Number(numeric[2]) * 60 + Number(numeric[3] ?? 0));
  else if (zone) offsetMinutes = zones[zone] * 60;
  return Date.UTC(y, m - 1, d, hour, minute, second) - offsetMinutes * 60_000;
}

export const jakartaDate = (ms: number) => new Date(ms + JAKARTA_MINUTES * 60_000).toISOString().slice(0, 10);
