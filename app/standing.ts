import { defaultPolicy } from "../domain/spendingPolicy";
import { signGap, signLevel, type SignLevel } from "../domain/spendingRules";
import { compact } from "../domain/money";
import { formatUnsignedAmount } from "./money";

export { compact } from "../domain/money";
type Level = SignLevel;
type Standing = { text: string; level: Level; gap: number | null };

/** How a Group stands against its usual, as words and a warning level. */
export function standing(
  amountMinor: number,
  usualMinor: number | null,
  short = false,
  rules = defaultPolicy,
): Standing {
  const money = short ? compact : (minor: number) => formatUnsignedAmount(minor);
  const result = (text: string, level: Level, gap: number | null) => ({ text, level, gap });
  if (usualMinor === null) return result("No usual yet", null, null);
  const gap = signGap(amountMinor, usualMinor);
  if (gap === null)
    return result(amountMinor > 0 ? "Usually nothing by now" : "Nothing yet", null, null);
  if (Math.abs(gap) <= Math.max((usualMinor * rules.usualPercent) / 100, rules.usualIdr * 100))
    return result("At usual", null, gap);
  if (gap < 0) return result(`${money(-gap)} under usual`, null, gap);
  const level = signLevel(amountMinor, usualMinor, rules);
  return result(`${money(gap)} above usual`, level, gap);
}
