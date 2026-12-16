import type { D1Database } from "@cloudflare/workers-types";
import type { GroupId } from "../domain/groups";

// Saved Payees and the model's guesses share one read so Home sees both in one batch.
export const categorySql = `
SELECT name, "group", NULL AS suggestion, ownerConfirmed AS confirmed, 0 AS guessed FROM payees WHERE userId = ?1
UNION ALL
SELECT name, "group", suggestion, 0, 1 FROM payeeAiGroups
  WHERE userId = ?1 AND ("group" IS NOT NULL OR suggestion IS NOT NULL)`;

export type CategoryRow = {
  name: string;
  group: GroupId | null;
  suggestion: GroupId | null;
  confirmed: number;
  guessed: number;
};

export function categoryBook(rows: CategoryRow[]) {
  const payees = new Map<string, GroupId>();
  const confirmed = new Set<string>();
  const automatic = new Map<string, GroupId>();
  const suggested = new Map<string, GroupId>();
  for (const row of rows) {
    if (row.guessed) {
      const offered = row.group ?? row.suggestion;
      if (offered && offered !== "own" && offered !== "people")
        (row.group ? automatic : suggested).set(row.name, offered);
      continue;
    }
    if (!row.group) continue;
    payees.set(row.name, row.group);
    if (row.confirmed) confirmed.add(row.name);
  }
  // A saved Payee beats a guess whichever row arrives first.
  for (const name of payees.keys()) {
    automatic.delete(name);
    suggested.delete(name);
  }
  return { payees, hints: { automatic, suggested, confirmed } };
}

export async function readCategories(db: D1Database, userId: string) {
  const rows = await db.prepare(categorySql).bind(userId).all<CategoryRow>();
  return categoryBook(rows.results);
}
