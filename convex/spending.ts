import { v } from "convex/values";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { suggestGroup } from "./groupSuggestion";
import { groupValidator } from "./groups";
import { isOwner } from "./owner";
import { payeeKey } from "./payee";
import { grabBookingCode, grabTrip, type GrabTrip } from "./grab";
import {
  groupsAgainstUsual,
  isMonth,
  jakartaDate,
  monthEnd,
  monthStart,
  repeatingPayments,
  shiftMonth,
  summarizeMonth,
  summarizePayee,
  summarizeTrends,
  validateToday,
} from "./spendingRules";

async function withGrabTrips<
  T extends {
    counterparty: string;
    amountMinor: number;
    currency: string;
  },
>(ctx: QueryCtx, transactions: T[]): Promise<(T & { trip?: GrabTrip })[]> {
  const bookingCodes = new Set(
    transactions.flatMap(({ counterparty }) => {
      const code = grabBookingCode(counterparty);
      return code ? [code] : [];
    }),
  );
  const receipts = new Map(
    await Promise.all(
      [...bookingCodes].map(
        async (code) =>
          [
            code,
            await ctx.db
              .query("grabReceipts")
              .withIndex("by_bookingCode", (q) => q.eq("bookingCode", code))
              .collect(),
          ] as const,
      ),
    ),
  );
  return transactions.map((transaction) => {
    const code = grabBookingCode(transaction.counterparty);
    const trip = grabTrip(transaction, code ? (receipts.get(code) ?? []) : []);
    return trip ? { ...transaction, trip } : transaction;
  });
}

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
    const ends = await ctx.db.query("repeatingPaymentEnds").collect();
    const endMap = new Map(
      ends.map((end) => [JSON.stringify([end.name, end.currency]), end.lastPaidAt]),
    );
    const oldest = await ctx.db
      .query("transactions")
      .withIndex("by_occurredAt")
      .order("asc")
      .first();
    const summary = summarizeMonth(transactions, payeeMap, args.month, args.throughDay);
    const ungrouped = new Set(
      summary.transactions
        .filter(({ group }) => group === null)
        .map(({ counterparty }) => payeeKey(counterparty)),
    );
    return {
      ...summary,
      against: groupsAgainstUsual(transactions, payeeMap, args.month, args.throughDay),
      transactions: await withGrabTrips(ctx, summary.transactions),
      suggestions: [...ungrouped].flatMap((name) => {
        const group = suggestGroup(name, payeeMap);
        return group === null ? [] : [{ name, group }];
      }),
      repeating: repeatingPayments(
        transactions,
        payeeMap,
        monthEnd(args.month, args.throughDay),
        endMap,
      ),
      earliestMonth: oldest === null ? null : jakartaDate(oldest.occurredAt).slice(0, 7),
    };
  },
});

export const payee = query({
  args: { name: v.string(), today: v.string() },
  handler: async (ctx, { name, today }) => {
    if (name.trim().length === 0 || name.length > 200) {
      throw new Error("Use a Payee name from 1 to 200 characters.");
    }
    validateToday(today);
    if (!(await isOwner(ctx))) return null;
    const transactions = (
      await ctx.db.query("transactions").withIndex("by_occurredAt").order("desc").collect()
    ).filter(({ counterparty }) => payeeKey(counterparty) === name);
    const payees = await ctx.db.query("payees").collect();
    const payeeMap = new Map(payees.map(({ name, group }) => [name, group]));
    const summary = summarizePayee(transactions, payeeMap.get(name) ?? null, today);
    return {
      ...summary,
      name,
      counterparty: summary.transactions[0]?.counterparty ?? name,
      suggestedGroup: suggestGroup(name, payeeMap),
      transactions: await withGrabTrips(ctx, summary.transactions),
    };
  },
});

export const trends = query({
  args: { today: v.string() },
  handler: async (ctx, { today }) => {
    validateToday(today);
    if (!(await isOwner(ctx))) return null;
    const currentMonth = today.slice(0, 7);
    const oldest = await ctx.db
      .query("transactions")
      .withIndex("by_occurredAt")
      .order("asc")
      .first();
    const transactions = await ctx.db
      .query("transactions")
      .withIndex("by_occurredAt", (q) =>
        q
          .gte("occurredAt", monthStart(shiftMonth(currentMonth, -11)))
          .lt("occurredAt", monthEnd(currentMonth, Number(today.slice(8, 10)))),
      )
      .collect();
    const payees = await ctx.db.query("payees").collect();
    return summarizeTrends(
      transactions,
      new Map(payees.map((payee) => [payee.name, payee.group])),
      today,
      oldest === null ? null : jakartaDate(oldest.occurredAt).slice(0, 7),
    );
  },
});

export const endRepeatingPayment = mutation({
  args: { counterparty: v.string(), currency: v.string(), lastPaidAt: v.number() },
  handler: async (ctx, { counterparty, currency, lastPaidAt }) => {
    if (!(await isOwner(ctx))) throw new Error("Only the Owner can end a Repeating Payment.");
    const name = payeeKey(counterparty);
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error("Use a three-letter currency code.");
    if (!Number.isSafeInteger(lastPaidAt) || lastPaidAt < 0 || lastPaidAt > 8.64e15) {
      throw new Error("Use a valid lastPaidAt timestamp.");
    }
    const end = await ctx.db
      .query("repeatingPaymentEnds")
      .withIndex("by_name_currency", (q) => q.eq("name", name).eq("currency", currency))
      .unique();
    if (end === null) {
      await ctx.db.insert("repeatingPaymentEnds", { name, currency, lastPaidAt });
    } else if (lastPaidAt > end.lastPaidAt) {
      await ctx.db.patch(end._id, { lastPaidAt });
    }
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
