import { z } from "zod";
import type { ChatEvent, ChatList, ChatPage, ChatSummary, ChatTurn, Evidence } from "../domain/ask";
import { askAgent } from "./agent";
import { askAccess } from "./ask-access";
import type { Env } from "./env";
import { HttpError } from "./errors";
import { agentConfig } from "./sumopod";

const day = 86400000;
const threadId = z.uuid();
const input = z.strictObject({
  thread: threadId.nullable(),
  question: z.string().trim().min(1).max(500),
});
const pageSize = 20;

function retention(env: Env, owner: string) {
  return env.FUD_PAID_OWNER_IDS?.split(",").some((id) => id.trim() === owner) ? 365 : 3;
}

function cursor(url: URL) {
  const n = Number(url.searchParams.get("before") ?? Number.MAX_SAFE_INTEGER);
  if (!Number.isSafeInteger(n) || n <= 0) throw new HttpError(400, "Invalid page.");
  return n;
}

type Stored = Omit<ChatTurn, "result"> & { answer: string; evidence: string };

export async function history(
  env: Env,
  owner: string,
  url: URL,
  now = Date.now(),
): Promise<ChatList | ChatPage> {
  const days = retention(env, owner);
  const cutoff = now - days * day;
  const before = cursor(url);
  const id = url.searchParams.get("thread");
  if (id !== null) {
    if (!threadId.safeParse(id).success) throw new HttpError(400, "Invalid chat.");
    const { results } = await env.DB.prepare(
      `
      SELECT id,createdAt,MIN(expiresAt,createdAt+?6) AS expiresAt,question,answer,evidence FROM chatTurns
      WHERE userId=?1 AND thread=?2 AND createdAt>?3 AND expiresAt>?4 AND id<?5
      ORDER BY id DESC LIMIT ?7`,
    )
      .bind(owner, id, cutoff, now, before, days * day, pageSize + 1)
      .all<Stored>();
    return {
      turns: results
        .slice(0, pageSize)
        .reverse()
        .map(({ answer, evidence, ...turn }) => ({
          ...turn,
          result: {
            answer,
            evidence: JSON.parse(evidence) as Evidence[],
            proposals: [],
            changes: [],
          },
        })),
      more: results.length > pageSize,
    };
  }
  const { results } = await env.DB.prepare(
    `
    WITH threads AS (
      SELECT thread,MAX(id) AS last,MIN(id) AS first,MAX(createdAt) AS updatedAt
      FROM chatTurns WHERE userId=?1 AND createdAt>?2 AND expiresAt>?3
      GROUP BY thread HAVING MAX(id)<?4 ORDER BY last DESC LIMIT ?5
    )
    SELECT t.thread,t.last,t.updatedAt,substr(c.question,1,80) AS title,
           MIN(c.expiresAt,c.createdAt+?6) AS titleExpiresAt
    FROM threads t JOIN chatTurns c ON c.userId=?1 AND c.id=t.first
    ORDER BY t.last DESC`,
  )
    .bind(owner, cutoff, now, before, pageSize + 1, days * day)
    .all<ChatSummary>();
  return { days, threads: results.slice(0, pageSize), more: results.length > pageSize };
}

export async function removeChat(env: Env, owner: string, body: unknown) {
  const parsed = z.strictObject({ thread: threadId }).safeParse(body);
  if (!parsed.success) throw new HttpError(400, "Invalid chat.");
  await env.DB.prepare("DELETE FROM chatTurns WHERE userId=? AND thread=?")
    .bind(owner, parsed.data.thread)
    .run();
  return { deleted: true };
}

export async function chat(
  env: Env,
  owner: string,
  body: unknown,
  record?: (status: number, bytes: number) => void,
) {
  const parsed = input.safeParse(body);
  if (!parsed.success) throw new HttpError(400, "Invalid question.");
  const { question, thread: existing } = parsed.data;
  const thread = existing ?? crypto.randomUUID();
  const access = await askAccess(env, owner);
  if (!access.available || access.mode === "off")
    throw new HttpError(403, "Allow DeepSeek in Settings.");
  const lifetime = retention(env, owner) * day;
  const now = Date.now();
  // Bound context independently of the length of the saved conversation.
  const previous = existing
    ? (
        await env.DB.prepare(
          `
    SELECT question,substr(answer,1,1200) AS answer FROM chatTurns
    WHERE userId=? AND thread=? AND createdAt>? AND expiresAt>? ORDER BY id DESC LIMIT 4`,
        )
          .bind(owner, thread, now - lifetime, now)
          .all<{ question: string; answer: string }>()
      ).results.reverse()
    : [];
  if (existing && !previous.length) throw new HttpError(404, "Chat expired.");
  let closed = false;
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let bytes = 0;
      let status = 200;
      function emit(event: ChatEvent) {
        if (closed) return;
        const chunk = encoder.encode(JSON.stringify(event) + "\n");
        bytes += chunk.byteLength;
        controller.enqueue(chunk);
      }
      let result: ChatTurn["result"] | undefined;
      try {
        result = await askAgent(agentConfig(env, owner), env.DB, owner, { question }, now, {
          previous,
          progress: (step) => emit({ type: "progress", step }),
          generation: access.generation,
        });
        emit({ type: "progress", step: { kind: "save" } });
        const createdAt = Date.now();
        const expiresAt = createdAt + lifetime;
        // Do not revive a deleted conversation or store a response after permission changes.
        const saved = await env.DB.prepare(
          `
          INSERT INTO chatTurns(userId,thread,createdAt,expiresAt,question,answer,evidence)
          SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE EXISTS
            (SELECT 1 FROM askAccess WHERE userId=?1 AND generation=?8 AND mode!='off')
          AND (?9 OR EXISTS (SELECT 1 FROM chatTurns WHERE userId=?1 AND thread=?2 AND expiresAt>?3 AND createdAt>?10))
          RETURNING id`,
        )
          .bind(
            owner,
            thread,
            createdAt,
            expiresAt,
            question,
            result.answer,
            JSON.stringify(result.evidence),
            access.generation,
            Number(!existing),
            createdAt - lifetime,
          )
          .first<{ id: number }>();
        if (!saved) throw new HttpError(409, "Chat changed.");
        emit({
          type: "done",
          thread,
          turn: { id: saved.id, createdAt, expiresAt, question, result },
        });
      } catch (err) {
        status = err instanceof HttpError ? err.status : 502;
        // A category write can commit before the separate history insert fails.
        if (result?.changes.length) {
          const createdAt = Date.now();
          emit({
            type: "done",
            thread: null,
            turn: {
              id: -createdAt,
              createdAt,
              expiresAt: createdAt + lifetime,
              question,
              result: {
                answer: "Kategori sudah berubah, tetapi obrolan ini tidak tersimpan.",
                changes: result.changes,
                proposals: [],
                evidence: [],
              },
            },
          });
        } else emit({ type: "error", status });
      } finally {
        record?.(status, bytes);
        if (!closed) controller.close();
      }
    },
    cancel() {
      closed = true;
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "private, no-store, no-transform",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
