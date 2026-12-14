import type { D1Database } from "@cloudflare/workers-types";
import { resolveCategories } from "../domain/groupSuggestion";
import type { GroupId } from "../domain/groups";
import {
  merchantPolicy,
  minBusinessConfidence,
  type MerchantEvidence,
} from "../domain/merchantTypes";

export const merchantModel = "jev-1.14.0";
export const typeVersion = merchantModel + "/business-v1";
export const categorySql = `
 SELECT name,"group",NULL AS brand,NULL AS kind,NULL AS confidence,ownerConfirmed AS confirmed FROM payees WHERE userId=?1
 UNION ALL
 SELECT m.name,NULL,m.brand,t.kind,t.confidence,CASE WHEN p.ownerConfirmed=1 THEN p."group" END
 FROM merchantNames m
 JOIN merchantTypes t ON t.userId=m.userId AND t.brand=m.brand
 LEFT JOIN payees p ON p.userId=m.userId AND p.name=m.name
 WHERE m.userId=?1 AND t.version='${typeVersion}' AND t.kind IS NOT NULL AND t.confidence>=${minBusinessConfidence}
 AND EXISTS(SELECT 1 FROM merchantAccess WHERE userId=?1 AND enabled=1)`;

export type CategoryRow =
  | { name: string; group: GroupId; brand: null; confirmed: number }
  | (MerchantEvidence & { group: null });
export function categoryBook(rows: CategoryRow[]) {
  const payees = new Map<string, GroupId>();
  const confirmed = new Set<string>();
  const evidence: MerchantEvidence[] = [];
  for (const row of rows) {
    if (row.brand === null) {
      payees.set(row.name, row.group);
      if (row.confirmed) confirmed.add(row.name);
    } else evidence.push(row);
  }
  const policy = merchantPolicy(evidence);
  const automatic = new Map<string, GroupId>();
  for (const { name, brand, kind } of evidence) {
    const group = policy(brand, kind);
    if (group && !payees.has(name)) automatic.set(name, group);
  }
  return { payees, hints: { automatic, confirmed }, policy };
}

export async function readCategories(db: D1Database, userId: string) {
  const rows = await db.prepare(categorySql).bind(userId).all<CategoryRow>();
  return categoryBook(rows.results);
}

/** The category the app shows for each of the Owner's Payees: saved assignments and confident guesses. */
export async function effectiveCategories(db: D1Database, userId: string) {
  const [book, names] = await Promise.all([
    readCategories(db, userId),
    db
      .prepare(
        "SELECT payeeKey, COUNT(*) AS count FROM transactions WHERE userId = ? GROUP BY payeeKey",
      )
      .bind(userId)
      .all<{ payeeKey: string; count: number }>(),
  ]);
  const { effective } = resolveCategories(
    names.results.map(({ payeeKey }) => ({ counterparty: payeeKey })),
    book.payees,
    book.hints,
  );
  return { names: names.results, effective, assigned: book.payees };
}
