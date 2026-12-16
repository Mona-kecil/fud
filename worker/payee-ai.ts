import type { D1Database } from "@cloudflare/workers-types";
import { createGroupSuggester, suggestGroup } from "../domain/groupSuggestion";
import { groups, type GroupId } from "../domain/groups";
import { payeeKey } from "../domain/payee";
import { pickOwnerExamples, type SavedPayee } from "../domain/payeeExamples";
import { DEFAULT_GEMINI_MODEL } from "./ai-extract";
import { readCategories } from "./category-book";
import type { Env } from "./env";

export const IMPORT_CLASSIFY_LIMIT = 20;
const BACKFILL_NAMES_PER_OWNER = 25;
const BACKFILL_OWNERS = 20;
const BATCH_SIZE = 25;
const CONCURRENCY = 4;
// Candidates are read whole so names the keywords already settle cannot crowd out the rest.
const CANDIDATE_LIMIT = 1000;
// Bump when the prompt changes. Every answer cached under an older id is asked again.
const PROMPT_VERSION = "owner-examples-v1";

type Question = { name: string; amountMinor?: number; currency?: string };
type AiEnv = Pick<Env, "DB" | "GEMINI_API_KEY" | "GEMINI_MODEL">;
type Answer = Exclude<GroupId, "own"> | null;

const askable = groups.filter(({ id }) => id !== "own");
const askableIds = askable.map(({ id }) => id) as [
  Exclude<GroupId, "own">,
  ...Exclude<GroupId, "own">[],
];
const groupLabels = askable.map(({ id, label }) => `${id} (${label})`).join(", ");

function modelId(env: Pick<Env, "GEMINI_MODEL">) {
  return `${env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL}/${PROMPT_VERSION}`;
}

function amountText({ amountMinor, currency }: Question) {
  if (amountMinor === undefined) return "";
  const units = amountMinor / 100;
  const shown =
    !currency || currency === "IDR"
      ? `Rp ${Math.round(units).toLocaleString("id-ID")}`
      : `${currency} ${units.toLocaleString("en-US")}`;
  return ` (${shown})`;
}

function buildPrompt(questions: readonly Question[], examples: readonly SavedPayee[]) {
  return [
    "You classify Indonesian bank and QRIS payment counterparties into this Owner's personal spending groups.",
    `Groups: ${groupLabels}.`,
    "Use what you know about Indonesian brands, chains and apps. 'people' means a transfer to an individual person's name.",
    ...(examples.length
      ? [
          "Follow this Owner's own conventions, shown by Payees they already grouped:",
          ...examples.map(({ name, group }) => `${name} -> ${group}`),
        ]
      : []),
    "Return null for group when you are not reasonably sure. Do not guess from a single generic word.",
    "Return one entry per input name, same order, copying name exactly.",
    "",
    ...questions.map((question) => `- ${question.name}${amountText(question)}`),
  ].join("\n");
}

function readAnswers(raw: unknown, questions: readonly Question[]): Answer[] {
  const text = (
    raw as { candidates?: { content?: { parts?: { text?: unknown }[] } }[] }
  )?.candidates?.[0]?.content?.parts
    ?.map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("");
  const entries: unknown = JSON.parse(text ?? "");
  if (!Array.isArray(entries)) throw new Error("not an array");
  const group = (entry: unknown): Answer => {
    const value = (entry as { group?: unknown } | undefined)?.group;
    // People are never an automatic group.
    return value === "people" ? null : (askableIds.find((id) => id === value) ?? null);
  };
  return questions.map((question, index) =>
    group(
      entries.find((entry) => (entry as { name?: unknown } | null)?.name === question.name) ??
        entries[index],
    ),
  );
}

/** One Gemini call for a batch. Throws on any failure so a caller can tell an outage from "unsure". */
async function askGemini(
  env: AiEnv,
  questions: readonly Question[],
  examples: readonly SavedPayee[],
): Promise<Answer[]> {
  const model = env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY ?? "" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: buildPrompt(questions, examples) }] }],
        generationConfig: {
          temperature: 0,
          thinkingConfig: { thinkingLevel: "MINIMAL" },
          responseMimeType: "application/json",
          responseSchema: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                name: { type: "STRING" },
                group: { type: "STRING", enum: askableIds, nullable: true },
              },
              required: ["name", "group"],
            },
          },
        },
      }),
    },
  );
  if (!response.ok) throw new Error(`Gemini HTTP ${response.status}`);
  return readAnswers(await response.json(), questions);
}

async function savedPayees(db: D1Database, userId: string) {
  const { results } = await db
    .prepare(
      `SELECT p.name, p."group", (SELECT COUNT(*) FROM transactions t
         WHERE t.userId = p.userId AND t.payeeKey = p.name) AS transactions
       FROM payees p WHERE p.userId = ?1`,
    )
    .bind(userId)
    .all<SavedPayee>();
  return results;
}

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
         AND NOT EXISTS (SELECT 1 FROM payeeAiGroups a WHERE a.userId = t.userId AND a.name = t.payeeKey AND a.model = ?3)
       GROUP BY payeeKey ORDER BY latest DESC LIMIT ?2`,
    )
      .bind(userId, CANDIDATE_LIMIT, modelId(env))
      .all<{ name: string; amountMinor: number; currency: string }>(),
    readCategories(env.DB, userId),
  ]);
  const suggest = createGroupSuggester(payees, { ...hints, automatic: new Map() });
  return results.filter(({ name }) => !suggest(name)?.automatic);
}

/**
 * Ask Gemini for the group of Payees that have no saved group, no guess and no automatic
 * match, then cache each answer. "Unsure" is cached as a null group so the name is not
 * asked again under this prompt version. A failed call or unreadable answer caches nothing
 * and the names stay due. Only the Payee name, amount and currency leave the Worker.
 */
export async function classifyUnknownPayees(env: AiEnv, userId: string, limit: number) {
  if (!env.GEMINI_API_KEY) return;
  try {
    const names = (await candidates(env, userId)).slice(0, limit);
    if (!names.length) return;
    const saved = await savedPayees(env.DB, userId);
    const batches = Array.from({ length: Math.ceil(names.length / BATCH_SIZE) }, (_, i) =>
      names.slice(i * BATCH_SIZE, (i + 1) * BATCH_SIZE),
    );
    const model = modelId(env);
    await inPool(batches, async (batch) => {
      try {
        const examples = pickOwnerExamples(saved, new Set(batch.map(({ name }) => name)));
        const answers = await askGemini(env, batch, examples);
        const now = Date.now();
        // The Gmail connection can vanish during the call; it gates every write.
        await env.DB.batch(
          batch.map(({ name }, index) =>
            env.DB.prepare(
              `INSERT INTO payeeAiGroups (userId, name, "group", confidence, model, createdAt)
               SELECT ?1, ?2, ?3, NULL, ?4, ?5 WHERE EXISTS (SELECT 1 FROM gmailConnections WHERE userId = ?1)
               ON CONFLICT (userId, name) DO UPDATE SET "group" = excluded."group",
                 confidence = excluded.confidence, model = excluded.model, createdAt = excluded.createdAt`,
            ).bind(userId, name, answers[index], model, now),
          ),
        );
      } catch {
        console.error("fud_payee_ai_failed");
      }
    });
  } catch {
    console.error("fud_payee_ai_failed");
  }
}

export async function backfillPayeeGroups(env: AiEnv) {
  if (!env.GEMINI_API_KEY) return;
  const { results } = await env.DB.prepare(
    "SELECT DISTINCT userId FROM gmailConnections ORDER BY RANDOM() LIMIT ?",
  )
    .bind(BACKFILL_OWNERS)
    .all<{ userId: string }>();
  for (const { userId } of results)
    await classifyUnknownPayees(env, userId, BACKFILL_NAMES_PER_OWNER);
}

/**
 * Saved assignment, then keywords, then one Gemini call shown the Owner's own Payees.
 * An outage or missing key reads as no suggestion.
 */
export async function resolveGroupSuggestion(
  env: AiEnv,
  userId: string,
  counterparty: string,
  payees: ReadonlyMap<string, GroupId>,
  context: { amountMinor?: number; currency?: string; allowOwn?: boolean } = {},
): Promise<{
  payeeKey: string;
  groupId: GroupId | null;
  source: "deterministic" | "gemini" | "none";
  confidence: number | null;
}> {
  const key = payeeKey(counterparty);
  const none = { payeeKey: key, groupId: null, source: "none", confidence: null } as const;
  const existing = payees.get(key) ?? null;
  if (existing !== null) {
    if (!context.allowOwn && existing === "own") return none;
    return { payeeKey: key, groupId: existing, source: "deterministic", confidence: 1 };
  }
  const deterministic = suggestGroup(key, payees);
  if (deterministic !== null)
    return { payeeKey: key, groupId: deterministic, source: "deterministic", confidence: 1 };
  if (!env.GEMINI_API_KEY) return none;
  try {
    const examples = pickOwnerExamples(await savedPayees(env.DB, userId), new Set([key]));
    const [group] = await askGemini(
      env,
      [{ name: key, amountMinor: context.amountMinor, currency: context.currency }],
      examples,
    );
    return group ? { payeeKey: key, groupId: group, source: "gemini", confidence: null } : none;
  } catch {
    return none;
  }
}
