// @vitest-environment node
import { Miniflare } from "miniflare";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { applyMigrations } from "../scripts/local-schema.mjs";
import { payeeKey } from "../domain/payee";
import { askAgent, maxChanges, maxRounds } from "../worker/agent";
import { chat, history, removeChat } from "../worker/chat";
import { pruneOperations } from "../worker/operations";
import type { ChatEvent } from "../domain/ask";
import { askAccess, readAskMode, setAskAccess } from "../worker/ask-access";
import type { Env } from "../worker/env";
import { GroupChanges } from "../worker/group-changes";
import { readRevision } from "../worker/home";
import { Ledger } from "../worker/ledger";
import { agentConfig } from "../worker/sumopod";
import { setCategory } from "../worker/set-category";

let runtime: Miniflare;
let env: Env;
const requests: {
  messages: { role: string; content?: string }[];
  tools?: { function: { name: string } }[];
  max_tokens: number;
}[] = [];
const replies: object[] = [];
const ms = (date: string) => Date.parse(`${date}T12:00:00+07:00`);

beforeAll(async () => {
  runtime = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response()}}",
    d1Databases: ["DB"],
  });
  const DB = await runtime.getD1Database("DB");
  await applyMigrations(DB);
  env = {
    DB,
    SUMOPOD_API_KEY: "fixture-provider-key",
    SUMOPOD_MODEL: "deepseek-fixture",
    FUD_AGENT_OWNER_ID: "alice",
  } as unknown as Env;
}, 30_000);
afterAll(async () => runtime?.dispose());
beforeEach(async () => {
  await env.DB.batch(
    [
      "askAccess",
      "chatTurns",
      "aiUsage",
      "groupChangeBatches",
      "ownerGroupVersions",
      "mcpGrants",
      "transactions",
      "inboundEmails",
      "payees",
    ].map((table) => env.DB.prepare("DELETE FROM " + table)),
  );
  requests.length = 0;
  replies.length = 0;
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-24T13:30:00Z") });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://ai.sumopod.com/v1/chat/completions");
      expect((init.headers as Record<string, string>).Authorization).toBe(
        "Bearer fixture-provider-key",
      );
      requests.push(JSON.parse(String(init.body)));
      const reply = replies.shift();
      return reply
        ? Response.json({ choices: [reply], usage: { prompt_tokens: 10, completion_tokens: 5 } })
        : new Response("private-provider-error", { status: 500 });
    }),
  );
  await seed("alice", "STUDIO Ω", 100000, "2026-10-20");
  await seed("alice", "STUDIO Ω", 50000, "2026-10-21");
  await seed("alice", "WARUNG MAPLE", 30000, "2026-10-22");
  await seed("alice", "MAPLE MARKET", 20000, "2026-10-23");
  await seed("alice", "TRANSFER SENDIRI", 900000, "2026-10-23");
  await seed("bob", "STUDIO BOB", 700000, "2026-10-23");
  await new Ledger(env.DB, "alice").setPayeeGroup({
    counterparty: "TRANSFER SENDIRI",
    group: "own",
  });
  await env.DB.prepare("DELETE FROM groupChangeBatches").run();
  requests.length = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function seed(owner: string, name: string, amount: number, date: string) {
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO inboundEmails (userId,_id,_creationTime,gmailMessageId,mailbox,"from",subject,receivedAt,parse) VALUES (?,?,0,?,'private-mailbox','private-sender','private-subject',0,'{"status":"unrecognized"}')`,
    ).bind(owner, id, id),
    env.DB.prepare(
      `INSERT INTO transactions (userId,_id,_creationTime,emailId,amountMinor,currency,direction,counterparty,payeeKey,occurredAt,parserId) VALUES (?,?,0,?,?,'IDR','debit',?,?,?,'fixture')`,
    ).bind(owner, id, id, amount, name, payeeKey(name), ms(date)),
  ]);
}
const setMode = async (mode: "off" | "supervised" | "full", owner = "alice") => {
  const { generation } = await askAccess(env, owner);
  await setAskAccess(env, owner, { generation, mode });
};
const call = (name: string, args: object, id = "call-1") => ({
  finish_reason: "tool_calls",
  message: {
    content: null,
    tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
  },
});
const say = (content: string) => ({ finish_reason: "stop", message: { content } });
const ask = (text = "Berapa pengeluaranku bulan ini?", owner = "alice") =>
  askAgent(agentConfig(env, owner), env.DB, owner, { question: text });
const group = async (name: string, owner = "alice") =>
  (
    await env.DB.prepare('SELECT "group" AS g FROM payees WHERE userId=? AND name=?')
      .bind(owner, name)
      .first<{ g: string }>()
  )?.g ?? null;
const batches = async () =>
  (await env.DB.prepare("SELECT COUNT(*) AS n FROM groupChangeBatches").first<{ n: number }>())!.n;
const month = { measures: ["spent"], filter: { period: "2026-10" } };

// ---- the permission ----

test("the Owner's permission starts off, needs a fresh generation and bumps the Home revision", async () => {
  expect(await askAccess(env, "alice")).toEqual({ available: true, generation: 0, mode: "off" });
  expect(await askAccess(env, "bob")).toMatchObject({ available: false });
  const before = await readRevision(env.DB, "alice");
  await setAskAccess(env, "alice", { generation: 0, mode: "supervised" });
  expect(await readAskMode(env.DB, "alice")).toBe("supervised");
  expect(await readRevision(env.DB, "alice")).not.toBe(before);
  await expect(setAskAccess(env, "alice", { generation: 0, mode: "full" })).rejects.toMatchObject({
    status: 409,
  });
  await expect(
    setAskAccess(env, "alice", { generation: 1, mode: "full", extra: 1 }),
  ).rejects.toMatchObject({ status: 400 });
  await expect(setAskAccess(env, "alice", { generation: 1, mode: "root" })).rejects.toMatchObject({
    status: 400,
  });
  await expect(
    setAskAccess(env, "bob", { generation: 0, mode: "supervised" }),
  ).rejects.toMatchObject({ status: 503 });
  await setAskAccess(env, "alice", { generation: 1, mode: "off" });
  expect(await askAccess(env, "alice")).toMatchObject({ generation: 2, mode: "off" });
  await expect(setAskAccess(env, "bob", { generation: 0, mode: "off" })).resolves.toEqual({
    saved: true,
  });
  expect(await readAskMode(env.DB, "alice")).toBe("off");
});

test("a question needs the pilot, the permission and one short question", async () => {
  await expect(askAgent(null, env.DB, "bob", { question: "x" })).rejects.toMatchObject({
    status: 503,
  });
  await expect(ask()).rejects.toMatchObject({ status: 403 });
  await setMode("supervised");
  for (const input of [
    {},
    { question: " " },
    { question: "x".repeat(501) },
    { question: "ok", userId: "bob" },
    { question: "ok", shareAggregates: true },
  ])
    await expect(askAgent(agentConfig(env, "alice"), env.DB, "alice", input)).rejects.toMatchObject(
      { status: 400 },
    );
  expect(requests).toHaveLength(0);
});

// ---- the loop ----

test("query and calc round-trip, and the answer carries the tool results it used", async () => {
  await setMode("supervised");
  replies.push(
    call("query", {
      measures: ["spent", "count"],
      dimensions: ["merchant"],
      filter: { period: "2026-10" },
    }),
    call("calc", { expr: "round(1000+500+300+200, 0)" }, "call-2"),
    say("Bulan ini Rp 2.000 lewat 3 merchant."),
  );
  const result = await ask();
  expect(result.answer).toBe("Bulan ini Rp 2.000 lewat 3 merchant.");
  expect(result.proposals).toEqual([]);
  expect(result.changes).toEqual([]);
  expect(result.evidence).toEqual([
    {
      kind: "query",
      period: { from: "2026-10-01", to: "2026-10-24", partial: true },
      rows: [
        { merchant: "STUDIO Ω", spent: 1500, count: 2 },
        { merchant: "WARUNG MAPLE", spent: 300, count: 1 },
        { merchant: "MAPLE MARKET", spent: 200, count: 1 },
      ],
      total: { spent: 2000, count: 4 },
      more: 0,
    },
    { kind: "calc", expr: "round(1000+500+300+200, 0)", result: 2000 },
  ]);
  expect(requests).toHaveLength(3);
  expect(requests[0].tools?.map((tool) => tool.function.name)).toEqual([
    "query",
    "calc",
    "set_category",
  ]);
  expect(requests[0].max_tokens).toBe(4096);
  expect(requests[0].messages[0].content).toContain("Today is 2026-10-24 (Saturday)");
  expect(requests[0].messages[0].content).toContain("24 of 31 days");
  // The model sees tool results, never another Owner's rows, tokens or the Owner id.
  const sent = JSON.stringify(requests);
  expect(sent).toContain('\\"spent\\":1500');
  expect(sent).not.toMatch(/STUDIO BOB|fixture-provider-key|alice|bob|private-|userId/);
  expect(
    await env.DB.prepare("SELECT calls FROM aiUsage WHERE userId='alice' AND feature='ask'").first(
      "calls",
    ),
  ).toBe(3);
});

test("a tool error goes back to the model, which can correct it", async () => {
  await setMode("supervised");
  replies.push(
    call("query", { measures: ["spent"], filter: { period: "2026-13" }, owner: "bob" }),
    call("query", month, "call-2"),
    call("calc", { expr: "1/0" }, "call-3"),
    call("nothing", {}, "call-4"),
    say("Rp 2.000."),
  );
  const result = await ask();
  expect(result.answer).toBe("Rp 2.000.");
  expect(result.evidence).toHaveLength(1);
  const sent = requests
    .at(-1)!
    .messages.filter((m) => m.role === "tool")
    .map((m) => JSON.parse(m.content!));
  expect(sent[0]).toEqual({ error: expect.stringContaining('Unknown field "owner"') });
  expect(sent[2]).toEqual({ error: "Division by zero." });
  expect(sent[3]).toEqual({ error: "Unknown tool nothing." });
});

test("arguments that are not JSON come back as an error, not a crash", async () => {
  await setMode("supervised");
  replies.push(
    {
      finish_reason: "tool_calls",
      message: {
        content: null,
        tool_calls: [
          { id: "c", type: "function", function: { name: "query", arguments: "{oops" } },
        ],
      },
    },
    say("Maaf."),
  );
  expect((await ask()).answer).toBe("Maaf.");
  expect(JSON.parse(requests[1].messages.at(-1)!.content!)).toEqual({
    error: "Arguments were not valid JSON.",
  });
});

test("six rounds of tool calls, then one turn without tools must answer", async () => {
  await setMode("supervised");
  for (let i = 0; i < maxRounds; i++) replies.push(call("query", month, `call-${i}`));
  replies.push(say("Rp 2.000 bulan ini."));
  expect((await ask()).answer).toBe("Rp 2.000 bulan ini.");
  expect(requests).toHaveLength(maxRounds + 1);
  expect(requests.slice(0, maxRounds).every((r) => r.tools?.length === 3)).toBe(true);
  expect(requests[maxRounds].tools).toBeUndefined();
  // A model that still wants a tool on the last turn has no answer.
  for (let i = 0; i < maxRounds + 1; i++) replies.push(call("query", month, `again-${i}`));
  await expect(ask()).rejects.toMatchObject({
    status: 502,
    message: "Could not answer this spending question.",
  });
});

test("query rows are trimmed for the screen and the evidence list stays short", async () => {
  await setMode("supervised");
  for (let i = 0; i < 10; i++) await seed("alice", `MERCHANT ${i}`, 1000, "2026-10-10");
  replies.push(
    call("query", { measures: ["spent"], dimensions: ["merchant"], filter: { period: "2026-10" } }),
    say("Banyak."),
  );
  const [item] = (await ask()).evidence;
  expect(item.kind === "query" && item.rows).toHaveLength(8);
  expect(item.kind === "query" && item.more).toBe(5);
  const sums = (start: number) => ({
    finish_reason: "tool_calls",
    message: {
      content: null,
      tool_calls: Array.from({ length: 5 }, (_, i) => ({
        id: `c${start + i}`,
        type: "function",
        function: { name: "calc", arguments: JSON.stringify({ expr: `${start + i}+1` }) },
      })),
    },
  });
  replies.push(sums(0), sums(5), say("Selesai."));
  expect((await ask()).evidence).toHaveLength(8);
});

test("the call limit and provider failures end the question without leaking", async () => {
  await setMode("supervised");
  const limited = { ...env, FUD_AI_DAILY_CALLS: "1" } as Env;
  replies.push(call("query", month), say("tidak sampai"));
  await expect(
    askAgent(agentConfig(limited, "alice"), env.DB, "alice", { question: "x" }),
  ).rejects.toMatchObject({ status: 429 });
  expect(requests).toHaveLength(1);
  replies.length = 0;
  const generic = { status: 502, message: "Could not answer this spending question." };
  for (const reply of [
    { finish_reason: "length", message: { content: "private-partial-response" } },
    say("   "),
    { finish_reason: "content_filter", message: { content: "private-filtered" } },
  ]) {
    await env.DB.prepare("DELETE FROM aiUsage").run();
    replies.push(reply);
    const failure = await ask().catch((error: Error) => error);
    expect(failure).toMatchObject(generic);
    expect(String((failure as Error).message)).not.toContain("private-");
  }
  // No queued reply: the provider answers 500 with a body that must not reach the Owner.
  const down = await ask().catch((error: Error) => error);
  expect(down).toMatchObject(generic);
  expect(String((down as Error).message)).not.toContain("private-");
});

test("reasoning context stays within one question", async () => {
  await setMode("supervised");
  const first = call("query", month);
  replies.push(
    { ...first, message: { ...first.message, reasoning_content: "fixture-context" } },
    say("Satu."),
    say("Dua."),
  );
  await ask();
  expect(JSON.stringify(requests[1])).toContain("fixture-context");
  await ask();
  expect(JSON.stringify(requests[2])).not.toContain("fixture-context");
});

// ---- set_category ----

test("supervised mode proposes and never writes", async () => {
  await setMode("supervised");
  replies.push(
    call("set_category", { merchant: "studio", category: "Hiburan" }),
    say("Aku usulkan Studio jadi Hiburan. Setujui di aplikasi."),
  );
  const result = await ask("ubah studio jadi hiburan");
  expect(result.proposals).toEqual([
    { payee: "STUDIO Ω", from: null, to: "entertainment", affectedCount: 2 },
  ]);
  expect(result.changes).toEqual([]);
  expect(await group("STUDIO Ω")).toBeNull();
  expect(await batches()).toBe(0);
  expect(JSON.parse(requests[1].messages.at(-1)!.content!)).toMatchObject({
    status: "proposal",
    to: "entertainment",
  });
});

test("full mode writes through the Correction path and the batch undoes", async () => {
  await setMode("full");
  replies.push(
    call("set_category", { merchant: "STUDIO Ω", category: "entertainment" }),
    say("Sudah jadi Hiburan. Bisa dibatalkan."),
  );
  const result = await ask("ubah studio jadi hiburan");
  expect(result.proposals).toEqual([]);
  expect(result.changes).toEqual([
    { payee: "STUDIO Ω", from: null, to: "entertainment", id: expect.any(String) },
  ]);
  expect(await group("STUDIO Ω")).toBe("entertainment");
  expect(await group("STUDIO BOB", "bob")).toBeNull();
  const batch = await new GroupChanges(env.DB, "alice").batch(result.changes[0].id);
  expect(batch).toMatchObject({
    status: "applied",
    consentId: null,
    changes: [{ payeeKey: "STUDIO Ω", from: null, to: "entertainment" }],
  });
  // The next query sees the new category.
  replies.push(
    call("query", { measures: ["spent"], filter: { period: "2026-10", category: "Hiburan" } }),
    say("Rp 1.500."),
  );
  expect(
    ((await ask()).evidence[0] as unknown as { rows: { spent: number }[] }).rows[0].spent,
  ).toBe(1500);
  // Undo restores the earlier state, and a second Owner cannot reach the batch.
  await expect(new GroupChanges(env.DB, "bob").undo(result.changes[0].id)).rejects.toMatchObject({
    status: 404,
  });
  await new GroupChanges(env.DB, "alice").undo(result.changes[0].id);
  expect(await group("STUDIO Ω")).toBeNull();
});

test("set_category invalidates the session category cache within the same question", async () => {
  await setMode("full");
  const entertainmentQuery = {
    measures: ["spent"],
    filter: { period: "2026-10", category: "Hiburan" },
  };
  replies.push(
    call("query", entertainmentQuery, "q1"),
    call("set_category", { merchant: "STUDIO Ω", category: "entertainment" }, "c1"),
    call("query", entertainmentQuery, "q2"),
    say("Sekarang Rp 1.500 di Hiburan."),
  );
  const result = await ask("cek hiburan lalu ubah studio jadi hiburan lalu cek lagi");
  const queries = result.evidence.filter((item) => item.kind === "query");
  expect(queries).toHaveLength(2);
  expect((queries[0].rows[0] as { spent: number }).spent).toBe(0);
  expect((queries[1].rows[0] as { spent: number }).spent).toBe(1500);
});

test("a merchant that matches several Payees returns candidates and writes nothing", async () => {
  await setMode("full");
  replies.push(call("set_category", { merchant: "maple", category: "Belanja" }), say("Yang mana?"));
  const result = await ask();
  expect(result.changes).toEqual([]);
  expect(JSON.parse(requests[1].messages.at(-1)!.content!)).toEqual({
    status: "ambiguous",
    candidates: [
      { merchant: "MAPLE MARKET", category: "Belum dikategorikan", transactions: 1 },
      { merchant: "WARUNG MAPLE", category: "Makan & minum", transactions: 1 },
    ],
  });
  expect(await batches()).toBe(0);
});

test("set_category stays inside the Owner's record and the allowed categories", async () => {
  const run = (input: unknown, mode: "off" | "supervised" | "full" = "full", owner = "alice") =>
    setCategory(env.DB, owner, mode, input);
  expect(await run({ merchant: "STUDIO BOB", category: "food" })).toEqual({
    error: 'No merchant in your record matches "STUDIO BOB".',
  });
  expect(await run({ merchant: "STUDIO BOB", category: "food" }, "full", "bob")).toMatchObject({
    status: "applied",
    payee: "STUDIO BOB",
  });
  expect(await group("STUDIO Ω")).toBeNull();
  expect(await run({ merchant: "TRANSFER SENDIRI", category: "food" })).toEqual({
    error: "Change My accounts in Fud, not through Tanya Fud.",
  });
  for (const category of ["own", "Rekening sendiri", "Belum dikategorikan", "nonsense", 5, null])
    expect(await run({ merchant: "STUDIO", category }), String(category)).toEqual({
      error: expect.stringContaining("category must be one of"),
    });
  for (const input of [
    null,
    [],
    { merchant: "STUDIO" },
    { merchant: " ", category: "food" },
    { merchant: "x".repeat(81), category: "food" },
    { merchant: "STUDIO", category: "food", userId: "bob" },
    { merchant: 5, category: "food" },
  ])
    expect("error" in ((await run(input)) as object), JSON.stringify(input)).toBe(true);
  expect(await run({ merchant: "STUDIO", category: "food" }, "off")).toEqual({
    error: expect.stringContaining("may not use DeepSeek"),
  });
  expect(await group("STUDIO Ω")).toBeNull();
  // A guess counts as the current category: asking for what the app already shows changes nothing.
  expect(await run({ merchant: "WARUNG MAPLE", category: "Makan & minum" })).toEqual({
    status: "unchanged",
    payee: "WARUNG MAPLE",
    category: "Makan & minum",
  });
});

test("at most five category changes per question, and the mode is read when the tool runs", async () => {
  await setMode("full");
  for (let i = 0; i < maxChanges + 1; i++)
    await seed("alice", `TOKO ${String.fromCharCode(65 + i)}${i}`, 1000, "2026-10-10");
  for (let i = 0; i < maxChanges + 1; i++)
    replies.push(
      call(
        "set_category",
        { merchant: `TOKO ${String.fromCharCode(65 + i)}${i}`, category: "Belanja" },
        `c${i}`,
      ),
    );
  replies.push(say("Lima saja."));
  const result = await ask();
  expect(result.changes).toHaveLength(maxChanges);
  expect(JSON.parse(requests.at(-1)!.messages.at(-1)!.content!)).toEqual({
    error: `At most ${maxChanges} category changes per question.`,
  });
  // The Owner can switch the mode off while a question runs. The next write is refused.
  await seed("alice", "KEDAI Z", 1000, "2026-10-10");
  const first = call("query", month);
  replies.push(
    first,
    call("set_category", { merchant: "KEDAI Z", category: "Belanja" }, "late"),
    say("Tidak jadi."),
  );
  requests.length = 0;
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (...args) => {
    const response = await original(...args);
    if (requests.length === 1) await setMode("off");
    return response;
  });
  expect((await ask().catch(() => null))?.changes ?? []).toEqual([]);
  expect(await group("KEDAI Z")).toBeNull();
});

test("a failure after a saved change still returns the change so the Owner can undo it", async () => {
  await setMode("full");
  replies.push(call("set_category", { merchant: "STUDIO Ω", category: "entertainment" }));
  const result = await ask();
  expect(result.changes).toHaveLength(1);
  expect(result.answer).toMatch(/Jawaban terhenti/);
  expect(await group("STUDIO Ω")).toBe("entertainment");
});

const chats = (thread?: string) =>
  new URL("https://fud.example/ai/chats" + (thread ? "?thread=" + thread : ""));
async function talk(question: string, thread: string | null = null, environment = env) {
  const response = await chat(environment, "alice", { question, thread });
  const events = (await response.text())
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s) as ChatEvent);
  const done = events.at(-1);
  if (done?.type !== "done" || !done.thread) throw new Error(JSON.stringify(events));
  return { ...done, thread: done.thread, events };
}

test("chat streams only public progress and saves evidence with isolated follow-ups", async () => {
  await expect(chat(env, "alice", { question: "hello", thread: null })).rejects.toMatchObject({
    status: 403,
  });
  await setMode("supervised");
  await expect(
    chat(env, "alice", { question: "x", thread: null, userId: "bob" }),
  ).rejects.toMatchObject({ status: 400 });
  replies.push(call("query", month), say("Jawaban **1**"));
  const first = await talk("Berapa bulan ini?");
  expect(first.events.map((e) => (e.type === "progress" ? e.step.kind : e.type))).toEqual([
    "model",
    "query",
    "read",
    "model",
    "save",
    "done",
  ]);
  expect(JSON.stringify(first.events)).not.toMatch(
    /private-|tool_calls|reasoning_content|fixture-provider-key/,
  );
  expect(await history(env, "bob", chats(first.thread))).toEqual({ turns: [], more: false });
  await removeChat(env, "bob", { thread: first.thread });
  expect(await history(env, "alice", chats(first.thread))).toMatchObject({ turns: [first.turn] });
  for (let i = 2; i <= 6; i++) {
    replies.push(say("Jawaban " + i));
    await talk("Lanjut " + i, first.thread);
  }
  expect(
    requests
      .at(-1)!
      .messages.slice(1)
      .map((m) => m.content),
  ).toEqual([
    "Lanjut 2",
    "Jawaban 2",
    "Lanjut 3",
    "Jawaban 3",
    "Lanjut 4",
    "Jawaban 4",
    "Lanjut 5",
    "Jawaban 5",
    "Lanjut 6",
  ]);
  replies.push(say("Baru"));
  await talk("Obrolan baru");
  expect(requests.at(-1)!.messages).toHaveLength(2);
  await removeChat(env, "alice", { thread: first.thread });
  await expect(
    chat(env, "alice", { question: "Lanjut", thread: first.thread }),
  ).rejects.toMatchObject({ status: 404 });
});

test("each turn expires independently, with server-only 72-hour and 365-day cutoffs", async () => {
  await setMode("supervised");
  const paid = { ...env, FUD_PAID_OWNER_IDS: "bob, alice" };
  const day = 86400000;
  const start = Date.now();
  replies.push(say("A"), say("B"), say("C"));
  const first = await talk("Free");
  const year = await talk("Paid", null, paid);
  expect(first.turn.expiresAt).toBe(start + 3 * day);
  expect(year.turn.expiresAt).toBe(start + 365 * day);
  vi.setSystemTime(start + day);
  const next = await talk("Second", first.thread);
  vi.setSystemTime(start + 3 * day);
  expect(await history(env, "alice", chats())).toMatchObject({
    days: 3,
    threads: [{ title: "Second" }],
  });
  expect(await history(env, "alice", chats(first.thread))).toEqual({
    turns: [next.turn],
    more: false,
  });
  expect(await history(paid, "alice", chats())).toMatchObject({
    days: 365,
    threads: [{ title: "Second" }, { title: "Paid" }],
  });
  await pruneOperations(env);
  expect(await env.DB.prepare("SELECT COUNT(*) FROM chatTurns").first("COUNT(*)")).toBe(2);
  vi.setSystemTime(start + 365 * day);
  expect(await history(paid, "alice", chats())).toEqual({ days: 365, threads: [], more: false });
});

test("a model error or revocation mid-answer leaves no saved response", async () => {
  await setMode("supervised");
  const failed = await chat(env, "alice", { question: "A", thread: null });
  expect(await failed.text()).toContain('{"type":"error","status":502}');
  const gate = Promise.withResolvers<Response>();
  const start = Promise.withResolvers<void>();
  vi.mocked(fetch).mockImplementationOnce(() => {
    start.resolve();
    return gate.promise;
  });
  const response = await chat(env, "alice", { question: "B", thread: null });
  const reader = response.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('"kind":"model"');
  await start.promise;
  await setMode("off");
  gate.resolve(Response.json({ choices: [say("secret")] }));
  const chunks = [];
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    chunks.push(new TextDecoder().decode(chunk.value));
  }
  expect(chunks.join("")).toContain('"status":409');
  expect(chunks.join("")).not.toContain("secret");
  expect(await history(env, "alice", chats())).toMatchObject({ threads: [] });
});

test("a revoked full-access generation cannot claim a category write", async () => {
  await setMode("full");
  const { generation } = await askAccess(env, "alice");
  await setMode("off");
  await setMode("full");
  const args = { merchant: "STUDIO Ω", category: "Hiburan" };
  expect(await setCategory(env.DB, "alice", "full", args, generation)).toMatchObject({
    error: expect.any(String),
  });
  expect(await group("STUDIO Ω")).toBeNull();
});

test("a failed history insert still returns Undo for an already committed category change", async () => {
  await setMode("full");
  replies.push(
    call("set_category", { merchant: "STUDIO Ω", category: "Hiburan" }),
    say("Berhasil"),
  );
  await env.DB.prepare(
    "CREATE TRIGGER rejectChat BEFORE INSERT ON chatTurns BEGIN SELECT RAISE(ABORT,'failure'); END",
  ).run();
  try {
    const response = await chat(env, "alice", { question: "ubah studio", thread: null });
    const last = JSON.parse((await response.text()).trim().split("\n").at(-1)!);
    expect(last).toMatchObject({
      type: "done",
      thread: null,
      turn: { result: { changes: [{ payee: "STUDIO Ω" }] } },
    });
    await new GroupChanges(env.DB, "alice").undo(last.turn.result.changes[0].id);
    expect(await group("STUDIO Ω")).toBeNull();
  } finally {
    await env.DB.prepare("DROP TRIGGER rejectChat").run();
  }
});
