import { query } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";

export async function isOwner(ctx: Pick<QueryCtx, "auth">) {
  const identity = await ctx.auth.getUserIdentity();
  const ownerId = process.env.OWNER_WORKOS_USER_ID;
  return Boolean(ownerId && identity && identity.subject === ownerId);
}

export const get = query({
  args: {},
  handler: async (ctx) => ((await isOwner(ctx)) ? { isOwner: true as const } : null),
});
