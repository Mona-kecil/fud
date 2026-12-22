// Step 0's rules for what matches V1, and the architecture's rules for what fails a run.
import { localDate } from "../../core/calendar.ts";
import type { Grounding } from "../../core/ground.ts";
import { normalizeName, type ResolvedItem } from "../../core/resolve.ts";
import type { ExpectedItem, Fixture, Half } from "./fixtures.ts";

export type Got = { item: ResolvedItem; grounding: Grounding };
/** One item the model returned: resolved, or why it could not be. */
export type Entry = { got: Got | null; unresolved: string | null; failed: ReadonlyArray<string> };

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
  // A Grab receipt V1 kept out of its record names no time and no counterparty.
  if (want.occurredAt !== undefined) {
    const [wantDay, gotDay] = [localDate(want.occurredAt, "WIB"), localDate(item.occurredAt, "WIB")];
    // V1 dates a forwarded Apple receipt from the forwarded header, not from the receipt.
    if (wantDay !== gotDay && fixture.group !== "apple") note("date", wantDay, gotDay);
  }
  if (want.counterparty !== undefined) {
    const v1Name = normalizeName(want.counterparty);
    const habit =
      ownerNames.some((owner) => normalizeName(owner) === v1Name) ||
      !normalizeName(text).includes(v1Name);
    if (!habit && !sameName(want.counterparty, item.counterparty))
      note("counterparty", `"${want.counterparty}"`, `"${item.counterparty}"`);
  }
  // V1 prefixes some references, as in `apple:<order>`.
  if (
    want.reference &&
    !(item.reference && squashed(want.reference).endsWith(squashed(item.reference)))
  )
    note("reference", want.reference, item.reference);
  // A made fixture knows what it printed, so a near reading is a miss.
  if (want.exact) {
    if (want.occurredAt !== item.occurredAt)
      note("instant", new Date(want.occurredAt!).toISOString(), new Date(item.occurredAt).toISOString());
    if (squashed(want.reference ?? "") !== squashed(item.reference ?? ""))
      note("whole reference", want.reference, item.reference);
    if (want.account && !item.accountText?.endsWith(want.account))
      note("account", want.account, item.accountText);
  }
  return wrong;
}

export type Verdict = { matched: boolean; notes: string[]; wrong: string[] };

/**
 * One fixture's items against what they should be. A match needs every item right and grounded.
 * `wrong` fails the run whatever the count: money that would post and did not happen, or an
 * item too many.
 */
export function judge(
  fixture: Fixture,
  expected: ReadonlyArray<ExpectedItem>,
  entries: ReadonlyArray<Entry>,
  text: string,
  ownerNames: ReadonlyArray<string>,
): Verdict {
  const notes: string[] = [];
  const wrong: string[] = [];
  const left = entries.flatMap((entry) => entry.got ?? []);
  for (const want of expected) {
    const best = left
      .map((got) => ({ got, differs: differences(fixture, text, ownerNames, want, got) }))
      .sort((a, b) => a.differs.length - b.differs.length)[0];
    if (!best) {
      notes.push(`missing ${want.amountMinor} ${want.currency}`);
      continue;
    }
    left.splice(left.indexOf(best.got), 1);
    notes.push(...best.differs);
    if (!best.got.grounding.passed) continue;
    const { money, direction } = best.got.item;
    if (!sameMoney(want, best.got))
      wrong.push(money.currency === want.currency ? "wrong amount" : "wrong currency");
    if (direction !== want.direction) wrong.push("wrong direction");
  }
  for (const got of left)
    notes.push(`extra item ${got.item.money.amount} ${got.item.money.currency}`);
  if (entries.length > expected.length)
    wrong.push(`${entries.length} items where ${expected.length} is right`);
  for (const entry of entries) {
    if (entry.unresolved) notes.push(`unresolved ${entry.unresolved}`);
    if (entry.failed.length) notes.push(`fails grounding: ${entry.failed.join(" ")}`);
  }
  return { matched: notes.length === 0 && wrong.length === 0, notes, wrong };
}

/** Why the run fails; empty when it passes. */
export function gate(
  results: ReadonlyArray<{ name: string; half: Half; matched: boolean; wrong: string[] }>,
  baseline: Readonly<Record<Half, number>>,
  halves: ReadonlyArray<Half>,
): string[] {
  return halves.flatMap((half) => {
    const rows = results.filter((result) => result.half === half);
    const matches = rows.filter((result) => result.matched).length;
    return [
      ...(matches < baseline[half]
        ? [`${half}: ${matches} matches, baseline ${baseline[half]}`]
        : []),
      ...rows.flatMap((result) =>
        result.wrong.length ? [`${result.name}: ${result.wrong.join(", ")}`] : [],
      ),
    ];
  });
}
