import { formatUnsignedAmount } from "./money";

export const plural = (count: number, word: string) =>
  `${count} ${count === 1 ? word : `${word}s`}`;

// Indonesians read juta and ribu at a glance; a small space has no room for nine digits.
export function compact(minor: number) {
  const sign = minor < 0 ? "−" : "";
  const rupiah = Math.abs(minor) / 100;
  if (rupiah >= 1_000_000) {
    const digits = rupiah >= 10_000_000 ? 1 : 2;
    return `${sign}Rp ${(rupiah / 1_000_000).toLocaleString("id-ID", { maximumFractionDigits: digits })} jt`;
  }
  if (rupiah >= 1_000) return `${sign}Rp ${Math.round(rupiah / 1_000)} rb`;
  return `${sign}Rp ${Math.round(rupiah)}`;
}

// A sign needs both a share and a sum: 200% of a Rp 20.000 habit is pocket change,
// while 120% of Rent is Rp 750.000.
const above = { share: 0.1, minor: 50_000_00 };
const far = { share: 0.5, minor: 250_000_00 };

export type Level = "above" | "far" | null;
type Standing = { text: string; level: Level; gap: number | null };

/** How a Group stands against its usual, as words and a warning level. */
export function standing(amountMinor: number, usualMinor: number | null, short = false): Standing {
  const money = short ? compact : (minor: number) => formatUnsignedAmount(minor);
  const result = (text: string, level: Level, gap: number | null) => ({ text, level, gap });
  if (usualMinor === null) return result("No usual yet", null, null);
  if (usualMinor <= 0)
    return result(amountMinor > 0 ? "Usually nothing by now" : "Nothing yet", null, null);
  const gap = amountMinor - usualMinor;
  if (Math.abs(gap) <= Math.max(usualMinor * 0.03, 1_000_00)) return result("At usual", null, gap);
  if (gap < 0) return result(`${money(-gap)} under usual`, null, gap);
  const past = (bar: typeof above) => gap >= usualMinor * bar.share && gap >= bar.minor;
  const level = past(far) ? "far" : past(above) ? "above" : null;
  return result(`${money(gap)} above usual`, level, gap);
}
