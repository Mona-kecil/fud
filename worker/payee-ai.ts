import { createGroupSuggester } from "../domain/groupSuggestion";
import { CLEF_MODEL, askClefForGroup } from "./ai-extract";
import { readCategories } from "./category-book";
import type { Env } from "./env";

export const IMPORT_CLASSIFY_LIMIT = 20;
const BACKFILL_NAMES_PER_OWNER = 25;
const BACKFILL_OWNERS = 20;
const CONCURRENCY = 4;
// Candidates are read whole so names the keywords already settle cannot crowd out the rest.
const CANDIDATE_LIMIT = 1000;

type Candidate = { name: string; amountMinor: number; currency: string };
type AiEnv = Pick<Env, "DB" | "AI">;

async function inPool<T>(items: readonly T[], work: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await work(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
}

async function candidates(env: AiEnv, userId: string) {
  const [{ results }, { payees, hints }] = await Promise.all([
    // SQLite returns the bare columns of the row that holds MAX(occurredAt).
    env.DB.prepare(
      `SELECT payeeKey AS name, amountMinor, currency, MAX(occurredAt) AS latest FROM transactions t
       WHERE userId = ?1 AND direction = 'debit' AND incoming = 0 AND bankTransfer = 0
         AND EXISTS (SELECT 1 FROM gmailConnections c WHERE c.userId = t.userId)
         AND NOT EXISTS (SELECT 1 FROM payees p WHERE p.userId = t.userId AND p.name = t.payeeKey)
         AND NOT EXISTS (SELECT 1 FROM payeeAiGroups a WHERE a.userId = t.userId AND a.name = t.payeeKey)
       GROUP BY payeeKey ORDER BY latest DESC LIMIT ?2`,
    )
      .bind(userId, CANDIDATE_LIMIT)
      .all<Candidate>(),
    readCategories(env.DB, userId),
  ]);
  const suggest = createGroupSuggester(payees, { ...hints, automatic: new Map() });
  return results.filter(({ name }) => !suggest(name)?.automatic);
}

/**
 * Ask clef-flash for the group of Payees that have no saved group, no guess and no
 * automatic match, then cache each answer. An abstention is cached as a null group so
 * the name is not asked again. A failed call caches nothing and the name stays due.
 * Only the Payee name, amount and currency leave the Worker.
 */
export async function classifyUnknownPayees(env: AiEnv, userId: string, limit: number) {
  if (!env.AI) return;
  try {
    const names = (await candidates(env, userId)).slice(0, limit);
    await inPool(names, async ({ name, amountMinor, currency }) => {
      try {
        const answer = await askClefForGroup(env, name, { amountMinor, currency });
        // People are never an automatic group, so the cache holds no answer for them.
        const group = answer && answer.groupId !== "people" ? answer.groupId : null;
        // The Gmail connection can vanish during the run; it gates every write.
        await env.DB.prepare(
          `INSERT INTO payeeAiGroups (userId, name, "group", confidence, model, createdAt)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE EXISTS (SELECT 1 FROM gmailConnections WHERE userId = ?1)
           ON CONFLICT (userId, name) DO UPDATE SET "group" = excluded."group",
             confidence = excluded.confidence, model = excluded.model, createdAt = excluded.createdAt`,
        )
          .bind(
            userId,
            name,
            group,
            group && answer ? answer.confidence : null,
            CLEF_MODEL,
            Date.now(),
          )
          .run();
      } catch {
        console.error("fud_payee_ai_failed");
      }
    });
  } catch {
    console.error("fud_payee_ai_failed");
  }
}

export async function backfillPayeeGroups(env: AiEnv) {
  if (!env.AI) return;
  const { results } = await env.DB.prepare(
    "SELECT DISTINCT userId FROM gmailConnections ORDER BY RANDOM() LIMIT ?",
  )
    .bind(BACKFILL_OWNERS)
    .all<{ userId: string }>();
  for (const { userId } of results)
    await classifyUnknownPayees(env, userId, BACKFILL_NAMES_PER_OWNER);
}
