import type { D1Database } from "@cloudflare/workers-types";
import { z } from "zod";
import { askModes, type AskMode } from "../domain/ask";
import type { Env } from "./env";
import { HttpError } from "./errors";
import { agentConfig } from "./sumopod";

export async function readAskMode(db: D1Database, owner: string): Promise<AskMode> {
  const row = await db
    .prepare("SELECT mode FROM askAccess WHERE userId=?")
    .bind(owner)
    .first<{ mode: AskMode }>();
  return row?.mode ?? "off";
}

export async function askAccess(env: Env, owner: string) {
  const row = await env.DB.prepare("SELECT generation,mode FROM askAccess WHERE userId=?")
    .bind(owner)
    .first<{ generation: number; mode: AskMode }>();
  return {
    available: !!agentConfig(env, owner),
    generation: row?.generation ?? 0,
    mode: row?.mode ?? "off",
  };
}

/** The Owner's one-time permission. A stale generation is rejected, like every other access setting. */
export async function setAskAccess(env: Env, owner: string, input: unknown) {
  const parsed = z
    .strictObject({ generation: z.int().nonnegative(), mode: z.enum(askModes) })
    .safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Choose how Tanya Fud may use DeepSeek.");
  const { generation, mode } = parsed.data;
  if (mode !== "off" && !agentConfig(env, owner))
    throw new HttpError(503, "The spending assistant is unavailable.");
  const saved = await env.DB.prepare(
    `
  INSERT INTO askAccess(userId,generation,mode)
  SELECT ?1,?2+1,?3 WHERE ?2=0 OR EXISTS(SELECT 1 FROM askAccess WHERE userId=?1 AND generation=?2)
  ON CONFLICT(userId) DO UPDATE SET generation=generation+1,mode=excluded.mode
  WHERE generation=?2 RETURNING generation`,
  )
    .bind(owner, generation, mode)
    .first();
  if (!saved) throw new HttpError(409, "Reload the AI settings.");
  return { saved: true };
}
