import { compact } from "./money";
import { defaultPreferences } from "./preferences";
import { jakartaDate, signLevel, summarizeMonth } from "./spendingRules";

export type FarAboveAlert = {
  today: string;
  everydayMinor: number;
  usualMinor: number;
};

export function evaluateAlert(
  transactions: Parameters<typeof summarizeMonth>[0],
  payees: Parameters<typeof summarizeMonth>[1],
  now: number,
  bigThresholdMinor = defaultPreferences.bigThresholdMinor,
): FarAboveAlert | null {
  const today = jakartaDate(now);
  const { everydayMinor, normalMinor } = summarizeMonth(
    transactions,
    payees,
    today.slice(0, 7),
    Number(today.slice(8, 10)),
    bigThresholdMinor,
  );
  return normalMinor !== null && signLevel(everydayMinor, normalMinor) === "far"
    ? { today, everydayMinor, usualMinor: normalMinor }
    : null;
}

export function alertPayload({ today, everydayMinor, usualMinor }: FarAboveAlert) {
  const date = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "Asia/Jakarta",
  }).format(new Date(`${today}T00:00:00+07:00`));
  return {
    title: "Far above usual",
    body: `Everyday ${compact(everydayMinor)} by ${date} — ${compact(everydayMinor - usualMinor)} above usual.`,
    url: "/",
  };
}
