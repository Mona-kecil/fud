import { query } from "./_generated/server";
import { isOwner } from "./owner";

export const recent = query({
  args: {},
  handler: async (ctx) => {
    if (!(await isOwner(ctx))) return [];
    return ctx.db.query("transactions").withIndex("by_occurredAt").order("desc").take(50);
  },
});
