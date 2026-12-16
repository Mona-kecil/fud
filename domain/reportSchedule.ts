import type { ExportPeriod } from "./export";
import { jakartaDate } from "./spendingRules";

const DAY_MS = 24 * 60 * 60 * 1000;
const SEND_HOUR_MS = 8 * 60 * 60 * 1000;

// A Monday. Bi-weekly reports go out on every second Monday counted from here.
const biweeklyEpochMonday = "2026-01-05";

function shiftDays(isoDate: string, days: number) {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

function mondayOnOrBefore(isoDate: string) {
  const weekday = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  return shiftDays(isoDate, -((weekday + 6) % 7));
}

/**
 * The newest report whose 08:00 Asia/Jakarta send time has passed, as the last
 * day it covers. Weekly and bi-weekly reports cover the days before a Monday;
 * monthly reports cover the month before the 1st.
 */
export function latestDueThrough(period: ExportPeriod, nowMs: number): string {
  // The calendar date whose 08:00 is the latest one at or before now.
  const sendDate = jakartaDate(nowMs - SEND_HOUR_MS);
  if (period === "monthly") return shiftDays(`${sendDate.slice(0, 7)}-01`, -1);
  let monday = mondayOnOrBefore(sendDate);
  if (period === "biweekly") {
    const weeks = Math.round(
      (Date.parse(`${monday}T00:00:00Z`) - Date.parse(`${biweeklyEpochMonday}T00:00:00Z`)) /
        (7 * DAY_MS),
    );
    if (weeks % 2 !== 0) monday = shiftDays(monday, -7);
  }
  return shiftDays(monday, -1);
}
