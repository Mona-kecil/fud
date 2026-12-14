import type { D1Database } from "@cloudflare/workers-types";
import type { Failure } from "../domain/calc";
import type { AskMode, Change, Proposal } from "../domain/ask";
import type { GroupId } from "../domain/groups";
import { payeeKey } from "../domain/payee";
import { groupLabel } from "../app/groupLabel";
import { effectiveCategories } from "./category-book";
import { HttpError } from "./errors";
import { Ledger } from "./ledger";
import { categoryChoices, categoryId } from "./query";

export type SetCategoryResult =
  | ({ status: "proposal" } & Proposal)
  | ({ status: "applied" } & Change)
  | { status: "unchanged"; payee: string; category: string }
  | {
      status: "ambiguous";
      candidates: { merchant: string; category: string; transactions: number }[];
    }
  | Failure;

const show = (group: GroupId | null | undefined) =>
  group ? groupLabel(group) : "Belum dikategorikan";

/**
 * Changes one Payee's category for the verified Owner. The model names a merchant and a category;
 * Fud resolves the merchant against the Owner's own Payees, so no other record can be reached.
 * Supervised mode proposes. Full mode saves through the same path as the Correction screen,
 * which records the batch the Owner can undo.
 */
export async function setCategory(
  db: D1Database,
  owner: string,
  mode: AskMode,
  input: unknown,
  askGeneration?: number,
): Promise<SetCategoryResult> {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    return { error: "Send an object with merchant and category." };
  const extra = Object.keys(input).filter((key) => key !== "merchant" && key !== "category");
  if (extra.length) return { error: `Unknown field "${extra[0]}". Allowed: merchant, category.` };
  const { merchant, category } = input as { merchant?: unknown; category?: unknown };
  if (typeof merchant !== "string" || !merchant.trim() || merchant.length > 80)
    return { error: "merchant must be a non-empty string of at most 80 characters." };
  const to = typeof category === "string" ? categoryId(category) : null;
  if (!to) return { error: `category must be one of: ${categoryChoices.join(", ")}.` };
  if (mode === "off")
    return { error: "Tanya Fud may not use DeepSeek. The Owner can turn it on in Settings." };

  const key = payeeKey(merchant);
  const { names, effective } = await effectiveCategories(db, owner);
  const exact = names.filter((name) => name.payeeKey === key);
  const found = exact.length ? exact : names.filter((name) => name.payeeKey.includes(key));
  if (!found.length) return { error: `No merchant in your record matches "${merchant.trim()}".` };
  if (found.length > 1)
    return {
      status: "ambiguous",
      candidates: found
        .sort((a, b) => b.count - a.count || a.payeeKey.localeCompare(b.payeeKey))
        .slice(0, 10)
        .map(({ payeeKey: name, count }) => ({
          merchant: name,
          category: show(effective.get(name)),
          transactions: count,
        })),
    };
  const { payeeKey: payee, count } = found[0];
  const from = effective.get(payee) ?? null;
  if (from === "own") return { error: "Change My accounts in Fud, not through Tanya Fud." };
  if (from === to) return { status: "unchanged", payee, category: show(to) };
  if (mode === "supervised") return { status: "proposal", payee, from, to, affectedCount: count };
  try {
    const id = await new Ledger(db, owner).setPayeeGroup(
      { counterparty: payee, group: to },
      askGeneration,
    );
    if (id === null) return { status: "unchanged", payee, category: show(to) };
    return { status: "applied", payee, from, to, id };
  } catch (error) {
    if (error instanceof HttpError && error.status === 409)
      return { error: "Categories changed meanwhile. Ask again." };
    throw error;
  }
}
