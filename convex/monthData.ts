import type { QueryCtx } from "./_generated/server";
import { monthEnd, monthStart, shiftMonth } from "./spendingRules";

export async function loadMonth(ctx: Pick<QueryCtx, "db">, month: string) {
  const transactions = await ctx.db
    .query("transactions")
    .withIndex("by_occurredAt", (q) =>
      q.gte("occurredAt", monthStart(shiftMonth(month, -6))).lt("occurredAt", monthEnd(month)),
    )
    .collect();
  const payees = await ctx.db.query("payees").collect();
  return { transactions, payees: new Map(payees.map(({ name, group }) => [name, group])) };
}
