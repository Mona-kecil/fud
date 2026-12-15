import type { D1Database } from "@cloudflare/workers-types";
import type { GroupId } from "../domain/groups";

export const categorySql =
  'SELECT name, "group", ownerConfirmed AS confirmed FROM payees WHERE userId = ?1';

export type CategoryRow = { name: string; group: GroupId; confirmed: number };

export function categoryBook(rows: CategoryRow[]) {
  const payees = new Map<string, GroupId>();
  const confirmed = new Set<string>();
  for (const row of rows) {
    payees.set(row.name, row.group);
    if (row.confirmed) confirmed.add(row.name);
  }
  return { payees, hints: { automatic: new Map<string, GroupId>(), confirmed } };
}

export async function readCategories(db: D1Database, userId: string) {
  const rows = await db.prepare(categorySql).bind(userId).all<CategoryRow>();
  return categoryBook(rows.results);
}
