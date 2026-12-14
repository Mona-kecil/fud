import { error } from "@sveltejs/kit";
import { z } from "zod";
import { privateHeaders } from "$lib/server/headers";
import { requestApi } from "$lib/server/api";
import {
  apiEndpoints,
  aiFeatures,
  backgroundJobs,
  operationsHours,
} from "../../../domain/operations";
import { stagingOrigin } from "../../../domain/staging";
import type { PageServerLoad } from "./$types";

const count = z.int().nonnegative();
const bound = z.int().nullable();
const schema = z.object({
  since: count,
  now: count,
  day: z.iso.date().optional(),
  every: count,
  aiDaily: z
    .array(
      z.object({
        day: z.iso.date(),
        feature: z.enum(aiFeatures),
        calls: count,
        priced: count,
        nanoUsd: count,
        failed: count,
      }),
    )
    .default([]),
  background: z
    .array(
      z.object({
        job: z.enum(backgroundJobs),
        completed: count,
        failed: count,
        lastFailure: count.nullable(),
      }),
    )
    .default([]),
  routes: z.array(
    z.object({
      endpoint: z.enum(apiEndpoints),
      samples: count,
      errors: count,
      limited: count.default(0),
      hours: z
        .array(z.object({ at: count, samples: count, p95: bound, errors: count, limited: count }))
        .default([]),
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
    latest: count.nullable().optional(),
    reconnect: count.optional(),
  }),
  usage: z.array(
    z.object({
      feature: z.enum(aiFeatures),
      calls: count,
      priced: count.default(0),
      nanoUsd: count.default(0),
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

export const load: PageServerLoad = async ({ locals, setHeaders, url }) => {
  setHeaders(privateHeaders);
  const { user, accessToken } = locals.auth;
  if (!user || !accessToken) error(404);
  const hours = operationsHours(url.searchParams.get("hours"));
  const response = await requestApi(hours === 24 ? "operations" : "operations?hours=168", {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
    redirect: "manual",
  }).catch(() => error(503, "The API Worker could not be reached."));
  if ([401, 403, 404].includes(response.status)) error(404);
  if (!response.ok) error(503, "Operations metrics are unavailable.");
  const parsed = schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) error(502, "The API Worker returned invalid metrics.");
  const environment =
    url.origin === stagingOrigin
      ? "Staging"
      : url.hostname === "fud.monosodiums.com"
        ? "Production"
        : "Local";
  return { ...parsed.data, environment, hours };
};
