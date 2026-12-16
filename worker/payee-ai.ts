import type { D1Database } from "@cloudflare/workers-types";
import { z } from "zod";
import { createGroupSuggester, suggestGroup } from "../domain/groupSuggestion";
import { groups, type GroupId } from "../domain/groups";
import { payeeKey } from "../domain/payee";
import { pickOwnerExamples, type SavedPayee } from "../domain/payeeExamples";
import { readCategories } from "./category-book";
import type { Env } from "./env";
import { geminiErrorStatus, geminiFetch } from "./gemini";

export const IMPORT_CLASSIFY_LIMIT = 20;
const DEFAULT_DECISION_MODEL = "gemini-decision-2";
const BACKFILL_NAMES_PER_OWNER = 300;
const BACKFILL_OWNERS = 20;
// One Decisions call answered 300 questions in about 1.8 s.
const BATCH_SIZE = 300;
const CONCURRENCY = 4;
// Benchmarked on 299 real hard Payees: 0.60 gave 94.4% precision with 0 people false positives.
const MIN_CONFIDENCE = 0.6;
// Below this the first choice is noise. Between this and MIN_CONFIDENCE it is offered, never applied.
const MIN_SUGGESTION = 0.25;
// Candidates are read whole so names the keywords already settle cannot crowd out the rest.
const CANDIDATE_LIMIT = 1000;
// Bump when the prompt or threshold changes. Cached answers under older ids are asked again.
const PROMPT_VERSION = "owner-examples-v2";
const DECISIONS_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/decisions";

type Question = { name: string; amountMinor?: number; currency?: string };
type AiEnv = Pick<Env, "DB" | "GEMINI_API_KEY" | "GEMINI_DECISION_MODEL" | "GEMINI_EGRESS">;
type AskableGroupId = Exclude<GroupId, "own">;
// A group is applied, a suggestion is only offered, and no answer carries both.
type Answer = { confidence: number | null } & (
  | { group: AskableGroupId; suggestion: null }
  | { group: null; suggestion: AskableGroupId }
  | { group: null; suggestion: null }
);

const askable = groups.filter(
  (group): group is (typeof groups)[number] & { id: AskableGroupId } => group.id !== "own",
);
const askableById = new Map<string, AskableGroupId>(askable.map(({ id }) => [id, id]));
const groupCriteria: Record<string, string> = Object.fromEntries(
  askable.map(({ id, label }) => [id, label]),
);
const groupGuide = askable.map(({ id, label }) => `- ${id}: ${label}`);

const decisionsResponseSchema = z.object({
  answers: z.record(
    z.string(),
    z.object({
      type: z.literal("choice"),
      choice: z.string(),
      confidence: z.number().min(0).max(1),
    }),
  ),
});

class DecisionError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

function decisionModel(env: Pick<Env, "GEMINI_DECISION_MODEL">) {
  return env.GEMINI_DECISION_MODEL || DEFAULT_DECISION_MODEL;
}

function modelId(env: Pick<Env, "GEMINI_DECISION_MODEL">) {
  return `${decisionModel(env)}/${PROMPT_VERSION}`;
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

function buildInput(examples: readonly SavedPayee[]) {
  return [
    "You classify Indonesian bank and QRIS payment counterparties into this Owner's personal spending groups.",
    "Spending groups:",
    ...groupGuide,
    "Use what you know about Indonesian brands, chains, and apps. 'people' means a transfer to an individual person's name.",
    ...(examples.length
      ? [
          "Follow this Owner's own conventions, shown by Payees they already grouped:",
          ...examples.map(({ name, group }) => `${name} -> ${group}`),
        ]
      : []),
  ].join("\n");
}

function buildQuestions(questions: readonly Question[]) {
  return Object.fromEntries(
    questions.map((question, index) => [
      `p_${index}`,
      {
        type: "choice",
        instructions: `Which spending group does this Indonesian payment counterparty belong to: ${question.name}${amountText(question)}?`,
        criteria: groupCriteria,
      },
    ]),
  );
}

function readAnswers(raw: unknown, count: number): Answer[] {
  const parsed = decisionsResponseSchema.safeParse(raw);
  if (!parsed.success) throw new DecisionError("parse");
  const { answers } = parsed.data;
  return Array.from({ length: count }, (_, index) => {
    const entry = answers[`p_${index}`];
    if (!entry) throw new DecisionError("parse");
    const { confidence } = entry;
    const matched = askableById.get(entry.choice) ?? null;
    // People are never offered or applied; a transfer to a person needs the Owner's own call.
    if (matched === null || matched === "people" || confidence < MIN_SUGGESTION)
      return { group: null, suggestion: null, confidence };
    if (confidence < MIN_CONFIDENCE) return { group: null, suggestion: matched, confidence };
    return { group: matched, suggestion: null, confidence };
  });
}

/** One Gemini Decisions call for a batch. Throws on any failure so a caller can tell an outage from "unsure". */
async function askGemini(
  env: AiEnv,
  questions: readonly Question[],
  examples: readonly SavedPayee[],
): Promise<Answer[]> {
  let response: Response;
  try {
    response = await geminiFetch(env, DECISIONS_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY ?? "" },
      body: JSON.stringify({
        model: decisionModel(env),
        input: buildInput(examples),
        questions: buildQuestions(questions),
      }),
    });
  } catch {
    throw new DecisionError("network");
  }
  if (!response.ok)
    throw new DecisionError(`http_${response.status}_${await geminiErrorStatus(response)}`);
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new DecisionError("parse");
  }
  return readAnswers(body, questions.length);
}

async function savedPayees(db: D1Database, userId: string) {
  const { results } = await db
    .prepare(
      `SELECT p.name, p."group", (SELECT COUNT(*) FROM liveTransactions t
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
      `SELECT payeeKey AS name, amountMinor, currency, MAX(occurredAt) AS latest FROM liveTransactions t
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
 * Ask Gemini Decisions for the group of Payees that have no saved group, no guess and no
 * automatic match, then cache each answer. A middling answer caches its first choice as a
 * suggestion. Weaker or "people" answers cache a null group with their confidence. Either way
 * the name is not asked again under this prompt version.
 * A failed call or unreadable answer caches nothing and the names stay due. Only the Payee
 * name, amount and currency leave the Worker.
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
              `INSERT INTO payeeAiGroups (userId, name, "group", suggestion, confidence, model, createdAt)
               SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE EXISTS (SELECT 1 FROM gmailConnections WHERE userId = ?1)
               ON CONFLICT (userId, name) DO UPDATE SET "group" = excluded."group",
                 suggestion = excluded.suggestion, confidence = excluded.confidence,
                 model = excluded.model, createdAt = excluded.createdAt`,
            ).bind(
              userId,
              name,
              answers[index].group,
              answers[index].suggestion,
              answers[index].confidence,
              model,
              now,
            ),
          ),
        );
      } catch (error) {
        console.error(
          "fud_payee_ai_failed",
          error instanceof DecisionError ? error.code : "unknown",
        );
      }
    });
  } catch {
    console.error("fud_payee_ai_failed", "query");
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
 * Saved assignment, then keywords, then one Gemini Decisions call shown the Owner's own Payees.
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
    const [answer] = await askGemini(
      env,
      [{ name: key, amountMinor: context.amountMinor, currency: context.currency }],
      examples,
    );
    return answer.group
      ? { payeeKey: key, groupId: answer.group, source: "gemini", confidence: answer.confidence }
      : none;
  } catch {
    return none;
  }
}
