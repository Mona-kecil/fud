import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { groupValidator } from "./groups";
import { isOwner } from "./owner";
import { payeeKey } from "./payee";
import {
  isMonth,
  jakartaDate,
  monthEnd,
  monthStart,
  repeatingPayments,
  shiftMonth,
  summarizeMonth,
} from "./spendingRules";

export const month = query({
  args: { month: v.string(), throughDay: v.optional(v.number()) },
  handler: async (ctx, args) => {
    if (!isMonth(args.month)) throw new Error("Use a month in YYYY-MM form.");
    if (
      args.throughDay !== undefined &&
      (!Number.isInteger(args.throughDay) || args.throughDay < 1 || args.throughDay > 31)
    ) {
      throw new Error("Use a day from 1 to 31.");
    }
    if (!(await isOwner(ctx))) return null;
    const transactions = await ctx.db
      .query("transactions")
      .withIndex("by_occurredAt", (q) =>
        q
          .gte("occurredAt", monthStart(shiftMonth(args.month, -6)))
          .lt("occurredAt", monthEnd(args.month)),
      )
      .collect();
    const payees = await ctx.db.query("payees").collect();
    const payeeMap = new Map(payees.map((payee) => [payee.name, payee.group]));
    const oldest = await ctx.db
      .query("transactions")
      .withIndex("by_occurredAt")
      .order("asc")
      .first();
    return {
      ...summarizeMonth(transactions, payeeMap, args.month, args.throughDay),
      repeating: repeatingPayments(transactions, payeeMap, monthEnd(args.month, args.throughDay)),
      earliestMonth: oldest === null ? null : jakartaDate(oldest.occurredAt).slice(0, 7),
    };
  },
});

export const setPayeeGroup = mutation({
  args: { counterparty: v.string(), group: v.union(groupValidator, v.null()) },
  handler: async (ctx, { counterparty, group }) => {
    if (!(await isOwner(ctx))) throw new Error("Only the Owner can change a group.");
    const name = payeeKey(counterparty);
    const payee = await ctx.db
      .query("payees")
      .withIndex("by_name", (q) => q.eq("name", name))
      .unique();
    if (group === null) {
      if (payee !== null) await ctx.db.delete(payee._id);
    } else if (payee === null) {
      await ctx.db.insert("payees", { name, group });
    } else {
      await ctx.db.patch(payee._id, { group });
    }
  },
});
