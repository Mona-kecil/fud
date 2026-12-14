import { error } from "@sveltejs/kit";
import { z } from "zod";
import { privateHeaders } from "$lib/server/headers";
import { read } from "$lib/server/bootstrap";
import type { PageServerLoad } from "./$types";

const count = z.int().nonnegative();
const bound = z.int().nullable();
const schema = z.object({
  since: count,
  now: count,
  every: count,
  routes: z.array(
    z.object({
      endpoint: z.enum(["home", "changes", "dashboard", "gmail", "history"]),
      samples: count,
      errors: count,
      p50: bound,
      p95: bound,
      bytes95: bound,
      rowsRead: count,
      rowsWritten: count,
      queries: count,
    }),
  ),
  integrity: z.object({ checks: count, repairs: count }),
  gmail: z.object({
    connections: count,
    errors: count,
    running: count,
    late: count,
    oldest: count.nullable(),
  }),
  usage: z.array(
    z.object({
      feature: z.enum(["ask", "category", "receipt"]),
      calls: count,
      priced: count.optional(),
      nanoUsd: count.optional(),
      today: count.nullable(),
      failed: count,
      measured: count,
      unsettled: count,
      prompt: count,
      completion: count,
      cached: count,
      cacheMeasured: count,
    }),
  ),
  limits: z.object({
    daily: count,
    monthly: count,
    receiptDaily: count,
    receiptMonthly: count,
    categoryDaily: count.optional(),
    categoryMonthly: count.optional(),
  }),
});

export const load: PageServerLoad = async ({ locals, setHeaders }) => {
  setHeaders(privateHeaders);
  const { user, accessToken } = locals.auth;
  if (!user || !accessToken) error(404);
  const result = await read("operations", accessToken, schema);
  if (result.kind !== "ready") error(result.reason === "transport" ? 503 : 404);
  return result.data;
};
