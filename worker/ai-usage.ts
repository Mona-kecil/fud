import { z } from "zod";
import { jakartaDate } from "../domain/spendingRules";
import { HttpError } from "./errors";
import type { Env } from "./env";

type Feature = "ask" | "category" | "receipt";
function limit(value: string | undefined, fallback: number) {
  if (value === undefined) return fallback;
  return /^\d{1,7}$/.test(value) ? Number(value) : 0;
}
export function limits(env: Env) {
  return {
    daily: limit(env.FUD_AI_DAILY_CALLS, 60),
    monthly: limit(env.FUD_AI_MONTHLY_CALLS, 600),
    categoryDaily: limit(env.FUD_AI_CATEGORY_DAILY, 12),
    categoryMonthly: limit(env.FUD_AI_CATEGORY_MONTHLY, 180),
    receiptDaily: limit(env.FUD_AI_RECEIPT_DAILY, 12),
    receiptMonthly: limit(env.FUD_AI_RECEIPT_MONTHLY, 240),
  };
}

const tokens = z.int().nonnegative().max(10_000_000);
const usageSchema = z.object({
  prompt_tokens: tokens,
  completion_tokens: tokens,
  prompt_cache_hit_tokens: tokens.optional(),
  prompt_tokens_details: z.object({ cached_tokens: tokens.optional() }).nullish(),
});

export async function reserveCall(env: Env, owner: string, feature: Feature) {
  const day = jakartaDate(Date.now());
  const { daily, monthly, receiptDaily, receiptMonthly, categoryDaily, categoryMonthly } =
    limits(env);
  // A single statement serializes budget checks across tabs, retries and queue consumers.
  const row = await env.DB.prepare(
    `
    INSERT INTO aiUsage(userId,day,feature,calls)
    SELECT ?1,?2,?3,1 FROM (
      SELECT COALESCE(SUM(calls),0) AS monthCalls,COALESCE(SUM(calls) FILTER(WHERE day=?2),0) AS dayCalls,
        COALESCE(SUM(calls) FILTER(WHERE feature=?3),0) AS featureMonthCalls,
        COALESCE(SUM(calls) FILTER(WHERE feature=?3 AND day=?2),0) AS featureDayCalls
      FROM aiUsage WHERE userId=?1 AND day BETWEEN ?4 AND ?2
    ) WHERE monthCalls<?5 AND dayCalls<?6 AND (?3='ask' OR (featureMonthCalls<?7 AND featureDayCalls<?8))
    ON CONFLICT(userId,day,feature) DO UPDATE SET calls=calls+1 RETURNING calls`,
  )
    .bind(
      owner,
      day,
      feature,
      day.slice(0, 7) + "-01",
      monthly,
      daily,
      feature === "category" ? categoryMonthly : receiptMonthly,
      feature === "category" ? categoryDaily : receiptDaily,
    )
    .first();
  if (!row) throw new HttpError(429, "Provider call limit reached.");
  return async (completed: boolean, usage: unknown, cost?: string | null) => {
    const usd = cost?.trim() ? Number(cost) : NaN;
    const priced = Number.isFinite(usd) && usd >= 0 && usd <= 1000;

    const decision =
      feature === "category"
        ? z.object({ input_tokens: tokens, output_tokens: tokens }).safeParse(usage).data
        : undefined;
    const measured = usageSchema.safeParse(
      decision
        ? { prompt_tokens: decision.input_tokens, completion_tokens: decision.output_tokens }
        : usage,
    ).data;
    const cached =
      measured?.prompt_cache_hit_tokens ?? measured?.prompt_tokens_details?.cached_tokens;
    const validCache = measured && cached !== undefined && cached <= measured.prompt_tokens;
    await env.DB.prepare(
      `UPDATE aiUsage SET priced=priced+?,nanoUsd=nanoUsd+?,completed=completed+?,failed=failed+?,measured=measured+?,
      prompt=prompt+?,completion=completion+?,cached=cached+?,cacheMeasured=cacheMeasured+?
      WHERE userId=? AND day=? AND feature=?`,
    )
      .bind(
        Number(priced),
        priced ? Math.round(usd * 1e9) : 0,
        Number(completed),
        Number(!completed),
        Number(!!measured),
        measured?.prompt_tokens ?? 0,
        measured?.completion_tokens ?? 0,
        validCache ? cached : 0,
        Number(!!validCache),
        owner,
        day,
        feature,
      )
      .run();
  };
}
