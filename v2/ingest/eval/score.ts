// Step 0's scoring, so a match here means what it meant for the baseline.
import { localDate } from "../../core/calendar.ts";
import type { Grounding } from "../../core/ground.ts";
import { normalizeName, type ResolvedItem } from "../../core/resolve.ts";
import type { ExpectedItem, Fixture } from "./fixtures.ts";

export type Got = { item: ResolvedItem; grounding: Grounding };

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j]!;
      row[j] = Math.min(above + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length]!;
}

const words = (value: string) =>
  normalizeName(value)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

function sameName(expected: string, got: string): boolean {
  const a = words(expected);
  const b = words(got);
  if (a === b) return true;
  if (Math.min(a.length, b.length) >= 3 && (a.includes(b) || b.includes(a))) return true;
  const [left, right] = [new Set(a.split(" ")), new Set(b.split(" "))];
  const shared = [...left].filter((word) => right.has(word)).length;
  if (shared / (left.size + right.size - shared) >= 0.5) return true;
  return 1 - distance(a, b) / Math.max(a.length, b.length) >= 0.8;
}

export const sameMoney = (want: ExpectedItem, { item }: Got) =>
  (item.money.amount === want.amountMinor && item.money.currency === want.currency) ||
  (want.currency === "IDR" && item.statedIdr === want.amountMinor);

const squashed = (value: string) => value.toLowerCase().replace(/\s+/g, "");

/**
 * What differs between V1's item and ours. A difference that comes from a V1 habit, and not
 * from a wrong read, is left out.
 */
export function differences(
  fixture: Fixture,
  text: string,
  ownerNames: ReadonlyArray<string>,
  want: ExpectedItem,
  got: Got,
): string[] {
  const { item } = got;
  const wrong: string[] = [];
  const note = (field: string, expected: unknown, actual: unknown) =>
    wrong.push(`${field}: V1 ${expected}, got ${actual}`);
  if (!sameMoney(want, got))
    note(
      "amount",
      `${want.amountMinor} ${want.currency}`,
      `${item.money.amount} ${item.money.currency}`,
    );
  if (want.direction !== item.direction) note("direction", want.direction, item.direction);
  const [wantDay, gotDay] = [localDate(want.occurredAt, "WIB"), localDate(item.occurredAt, "WIB")];
  // V1 dates a forwarded Apple receipt from the forwarded header, not from the receipt.
  if (wantDay !== gotDay && fixture.group !== "apple") note("date", wantDay, gotDay);
  const v1Name = normalizeName(want.counterparty);
  const habit =
    ownerNames.some((owner) => normalizeName(owner) === v1Name) ||
    !normalizeName(text).includes(v1Name);
  if (!habit && !sameName(want.counterparty, item.counterparty))
    note("counterparty", `"${want.counterparty}"`, `"${item.counterparty}"`);
  // V1 prefixes some references, as in `apple:<order>`.
  if (
    want.reference &&
    !(item.reference && squashed(want.reference).endsWith(squashed(item.reference)))
  )
    note("reference", want.reference, item.reference);
  return wrong;
}
