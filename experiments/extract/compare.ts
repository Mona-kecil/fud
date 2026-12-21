import { jakartaDate } from "./dates";
import type { Grounding } from "./ground";
import { normalizeName } from "./resolve";
import type { Expected } from "./v1";

export type Item = Expected["items"][number];
export type Match = "exact" | "fuzzy" | "miss";

const alnum = (value: string) => normalizeName(value).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length];
}

export function compareName(expected: string, got: string): Match {
  if (normalizeName(expected) === normalizeName(got)) return "exact";
  const a = alnum(expected);
  const b = alnum(got);
  if (a === b) return "fuzzy";
  if (Math.min(a.length, b.length) >= 3 && (a.includes(b) || b.includes(a))) return "fuzzy";
  const tokensA = new Set(a.split(" "));
  const tokensB = new Set(b.split(" "));
  const shared = [...tokensA].filter((token) => tokensB.has(token)).length;
  if (shared / (tokensA.size + tokensB.size - shared) >= 0.5) return "fuzzy";
  if (1 - distance(a, b) / Math.max(a.length, b.length) >= 0.8) return "fuzzy";
  return "miss";
}

export function referenceMatchesIgnoringPrefix(expected: string, got: string | undefined): boolean {
  if (!got) return false;
  const a = expected.toLowerCase().replace(/\s+/g, "");
  const b = got.toLowerCase().replace(/\s+/g, "");
  return a.endsWith(b);
}

export type FieldResult = {
  amount: boolean;
  amountViaIdr: boolean;
  direction: boolean;
  date: boolean;
  counterparty: Match;
  reference: ReferenceResult;
};

export type ReferenceResult = "match" | "mismatch" | "v1-has-none";

export type Pair = {
  expected: Item;
  got: Item;
  fields: FieldResult;
  informational: { bankTransfer: boolean };
  grounding: Grounding;
};

function compareReference(expected: string | undefined, got: string | undefined): ReferenceResult {
  if (!expected) return "v1-has-none";
  return referenceMatchesIgnoringPrefix(expected, got) ? "match" : "mismatch";
}

export function compareItem(expected: Item, got: Item, grounding: Grounding): Pair {
  const sameMoney = expected.amountMinor === got.amountMinor && expected.currency === got.currency;
  const viaIdr =
    !sameMoney &&
    expected.currency === "IDR" &&
    got.currency !== "IDR" &&
    got.idr === expected.amountMinor;
  return {
    expected,
    got,
    grounding,
    informational: { bankTransfer: expected.bankTransfer === got.bankTransfer },
    fields: {
      amount: sameMoney || viaIdr,
      amountViaIdr: viaIdr,
      direction: expected.direction === got.direction,
      date: jakartaDate(expected.occurredAt) === jakartaDate(got.occurredAt),
      counterparty: compareName(expected.counterparty, got.counterparty),
      reference: compareReference(expected.reference, got.reference),
    },
  };
}

export type Verdict = "exact" | "fuzzy" | "partial" | "count";

export type Scored = {
  verdict: Verdict;
  wrongFields: string[];
  pairs: Pair[];
  geminiOnly: { item: Item; grounding: Grounding }[];
  v1Only: Item[];
};

export function pairByBestAgreement(
  expected: Item[],
  got: { item: Item; grounding: Grounding }[],
): Scored {
  const pairs: Pair[] = [];
  const used = new Set<number>();
  const v1Only: Item[] = [];
  for (const want of expected) {
    let best: { index: number; pair: Pair; rank: number } | undefined;
    got.forEach(({ item, grounding }, index) => {
      if (used.has(index)) return;
      const pair = compareItem(want, item, grounding);
      const f = pair.fields;
      const rank =
        Number(f.amount) * 8 + Number(f.counterparty !== "miss") * 4 + Number(f.date) * 2 + Number(f.direction);
      if (!best || rank > best.rank) best = { index, pair, rank };
    });
    if (best) {
      used.add(best.index);
      pairs.push(best.pair);
    } else v1Only.push(want);
  }
  const geminiOnly = got.filter((_, index) => !used.has(index));
  const wrongFields = new Set<string>();
  let fuzzy = false;
  for (const { fields } of pairs) {
    if (!fields.amount) wrongFields.add("amount");
    if (!fields.direction) wrongFields.add("direction");
    if (!fields.date) wrongFields.add("date");
    if (fields.counterparty === "miss") wrongFields.add("counterparty");
    if (fields.counterparty === "fuzzy") fuzzy = true;
    if (fields.reference === "mismatch") wrongFields.add("reference");
  }
  const countOk = !v1Only.length && !geminiOnly.length;
  const verdict: Verdict = !countOk
    ? "count"
    : wrongFields.size
      ? "partial"
      : fuzzy
        ? "fuzzy"
        : "exact";
  return { verdict, wrongFields: [...wrongFields], pairs, geminiOnly, v1Only };
}
