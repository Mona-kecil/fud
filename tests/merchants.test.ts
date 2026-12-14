// @vitest-environment node
import { Miniflare } from "miniflare";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { applyMigrations } from "../scripts/local-schema.mjs";
import { publicBrand, merchantPolicy, type MerchantEvidence } from "../domain/merchantTypes";
import type { Env } from "../worker/env";
import {
  merchantAccess,
  setMerchantAccess,
  processMerchants,
  suggestCategory,
} from "../worker/merchants";
import { Ledger } from "../worker/ledger";
import { GroupChanges } from "../worker/group-changes";
import { AiRecord } from "../worker/ai-record";
import { readHome, readRevision } from "../worker/home";

let runtime: Miniflare;
let env: Env;
const requests: string[] = [];
const send = vi.fn();
const today = "2026-10-17";
const day = Date.parse(today + "T08:00:00+07:00");
const reply = (choice = "retail", confidence = 0.98) =>
  Response.json({
    answers: { business: { choice, confidence, type: "choice" } },
    usage: { input_tokens: 810, output_tokens: 110 },
  });
const enable = (generation = 0) =>
  setMerchantAccess(env, "alice", { generation, sharePublicBrands: true });
const disable = (generation = 1) =>
  setMerchantAccess(env, "alice", { generation, sharePublicBrands: false });
const drain = () => processMerchants(env, "alice");
const store = () => new Ledger(env.DB, "alice");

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
    JOBS: { send },
    SUMOPOD_API_KEY: "fixture",
    FUD_AGENT_OWNER_ID: "alice",
    FUD_MERCHANT_AI: "jev-1.14.0",
  } as unknown as Env;
});
afterAll(async () => runtime.dispose());
beforeEach(async () => {
  await env.DB.batch(
    [
      "merchantNames",
      "merchantAccess",
      "merchantTypes",
      "aiUsage",
      "inboundEmails",
      "payees",
      "groupChangeBatches",
      "ownerGroupVersions",
      "mcpGrants",
    ].map((table) => env.DB.prepare("DELETE FROM " + table)),
  );
  requests.length = 0;
  send.mockReset();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://ai.sumopod.com/v1/systemone");
      expect(init.redirect).toBe("manual");
      requests.push(String(init.body));
      return reply();
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function seed(name: string, owner = "alice", transfer = false) {
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO inboundEmails VALUES(?,?,0,?,'private-mailbox','sender','private-subject',?,'{}')`,
    ).bind(owner, id, id, day),
    env.DB.prepare(
      `INSERT INTO transactions(userId,_id,_creationTime,emailId,amountMinor,currency,direction,counterparty,payeeKey,occurredAt,parserId,bankTransfer)
 VALUES(?,?,0,?,123456,'IDR','debit',?,?,?,'fixture',?)`,
    ).bind(owner, id, id, name, name, day, Number(transfer)),
  ]);
}

test(
  "only opt-in public brands reach JeV, once per Owner and brand, without suffixes or other records",
  { timeout: 15000 },
  async () => {
    await seed("MUJI MALL PRIVATE 135");
    await seed("MUJI CITY 123");
    await seed("SECRET CUSTOMER");
    await seed("OPENAI ACCOUNT", "alice", true);
    await seed("OPENAI ACCOUNT");
    await seed("KOPI KENANGAN");
    await seed("MINISO", "bob");
    await drain();
    expect(requests).toEqual([]);
    await expect(enable()).resolves.toEqual({ saved: true });
    expect(send).toHaveBeenCalledExactlyOnceWith({ kind: "merchant", userId: "alice" });
    await expect(enable()).rejects.toMatchObject({ status: 409 });
    const before = await readRevision(env.DB, "alice");
    await drain();
    expect(requests).toHaveLength(1);
    expect(JSON.parse(requests[0])).toMatchObject({
      state: "Merchant: MUJI",
      model: "jev-1.14.0",
      questions: { business: { type: "choice" } },
    });
    expect(requests.join("")).not.toMatch(
      /owner|alice|private|mall|secret|123456|135|OPENAI|history|preferences|category|hint/i,
    );
    expect(await readRevision(env.DB, "alice")).not.toBe(before);
    await seed("MUJI NEW");
    await drain();
    const home = await readHome(env.DB, "alice", today);
    expect(
      home.transactions
        .filter((t) => t.counterparty.startsWith("MUJI"))
        .every((t) => t.group === "shopping"),
    ).toBe(true);
    expect(await store().payee("MUJI NEW", today)).toMatchObject({
      group: null,
      automaticGroup: "shopping",
    });
    expect((await store().history(today)).find((t) => t.counterparty === "MUJI NEW")?.group).toBe(
      "shopping",
    );
    expect((await store().month({ month: "2026-10" })).groups).toContainEqual(
      expect.objectContaining({ group: "shopping", count: 3 }),
    );
    const mcp = new AiRecord(env.DB, "alice");
    expect(
      (await mcp.payees({ limit: 100 })).items.find((i) => i.payeeKey === "MUJI NEW"),
    ).toMatchObject({ effectiveGroupId: "shopping", groupId: null });
    expect(
      (await mcp.transactions({ limit: 100, from: today, before: "2026-10-18" })).items.find(
        (i) => i.payeeKey === "MUJI NEW",
      ),
    ).toMatchObject({ effectiveGroupId: "shopping", groupId: null });
    expect(await new Ledger(env.DB, "bob").payee("MINISO", today)).not.toHaveProperty(
      "automaticGroup",
    );
    expect(requests).toHaveLength(1);
    await seed("MUJI NEW", "alice", true);
    expect(await store().payee("MUJI NEW", today)).not.toHaveProperty("automaticGroup");
    await disable();
    expect(await store().payee("MUJI CITY 123", today)).not.toHaveProperty("automaticGroup");
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM merchantTypes").first("n")).toBe(0);
    await enable(2);
    await drain();
    expect(requests).toHaveLength(2);
  },
);

test(
  "only explicit corrections from two independent brands personalize a type, with reversible provenance",
  { timeout: 15000 },
  async () => {
    await enable();
    for (const n of ["MINISO NORTH", "MINISO SOUTH", "MUJI", "IKEA", "DECATHLON"]) await seed(n);
    await drain();
    const category = async () => (await store().payee("IKEA", today)).automaticGroup;
    const set = (counterparty: string) => store().setPayeeGroup({ counterparty, group: "gifts" });
    expect(await category()).toBe("shopping");
    await set("MINISO NORTH");
    await set("MINISO SOUTH");
    expect(await category()).toBe("shopping");
    const changes = new GroupChanges(env.DB, "alice");
    const caller = { userId: "alice", clientId: "client", consentId: "grant" };
    await changes.grant(caller);
    await changes.setAccess("grant", "write");
    const batch = await changes.prepare(
      await changes.version(),
      [{ payeeKey: "MUJI", from: null, to: "gifts" }],
      caller,
    );
    await changes.apply(batch.id, caller);
    expect(await category()).toBe("shopping");
    await changes.undo(batch.id, caller);
    await set("MUJI");
    expect(await category()).toBe("gifts");
    const id = await store().setPayeeGroup({ counterparty: "MUJI", group: "food" });
    expect(await category()).toBe("shopping");
    await changes.undo(id!);
    expect(await category()).toBe("gifts");
    await store().setPayeeGroup({ counterparty: "IKEA", group: "own" });
    expect(await store().payee("IKEA", today)).toMatchObject({ group: "own" });
    expect((await store().payee("DECATHLON", today)).automaticGroup).not.toBe("own");
    await disable();
    expect((await store().payee("IKEA", today)).group).toBe("own");
    expect(requests).toHaveLength(4);
  },
);

test("overlapping work is coalesced and late results cannot survive opt-out and re-enable", async () => {
  await seed("MINISO");
  await enable();
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn(() => {
    started.resolve();
    return pending.promise;
  });
  vi.stubGlobal("fetch", fetcher);
  const first = drain();
  await started.promise;
  await drain();
  expect(fetcher).toHaveBeenCalledTimes(1);
  await disable();
  await enable(2);
  pending.resolve(reply());
  await first;
  expect(await env.DB.prepare("SELECT count(*) AS n FROM merchantTypes").first("n")).toBe(0);
  expect(await merchantAccess(env, "alice")).toEqual({
    enabled: true,
    generation: 3,
    available: true,
  });
  expect(await store().payee("MINISO", today)).not.toHaveProperty("automaticGroup");
});

test("unknown and weak answers are cached without affecting reports or spending on retries", async () => {
  await enable();
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(reply("unknown", 0.99))
    .mockResolvedValueOnce(reply("retail", 0.89));
  vi.stubGlobal("fetch", fetcher);
  for (const name of ["MUJI", "IKEA"]) {
    await seed(name);
    await drain();
    expect(await store().payee(name, today)).not.toHaveProperty("automaticGroup");
    expect(
      await suggestCategory(env, "alice", { payeeKey: name, shareBusinessName: true }),
    ).toEqual({ groupId: null });
  }
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test("category budget gates manual and background dispatch without stopping imports", async () => {
  await enable();
  await seed("MINISO");
  await seed("MUJI");
  const disabled = { ...env, FUD_AI_CATEGORY_DAILY: "0" };
  await processMerchants(disabled, "alice");
  const due = await env.DB.prepare("SELECT due FROM merchantNames WHERE userId='alice'").all<{
    due: number;
  }>();
  expect(due.results).toHaveLength(2);
  expect(
    due.results.every(
      (r) =>
        r.due > Date.now() &&
        new Date(r.due + 7 * 3600000).toISOString().endsWith("T00:00:00.000Z"),
    ),
  ).toBe(true);
  await expect(
    suggestCategory(disabled, "alice", { payeeKey: "MUJI", shareBusinessName: true }),
  ).rejects.toMatchObject({ status: 429 });
  expect(requests).toHaveLength(0);
  expect(await store().history(today)).toHaveLength(2);
  expect(await env.DB.prepare("SELECT count(*) AS n FROM merchantTypes").first("n")).toBe(0);
});

test("private recipients and ambiguous patterns cannot become spending exclusions", () => {
  expect(publicBrand("IDM INDOMARET D")).toBe("INDOMARET");
  expect(publicBrand("TRANSFER MINISO")).toBeNull();
  expect(publicBrand("GRAB@PRIVATE.EXAMPLE")).toBeNull();
  expect(publicBrand("SOMEONE ELSE")).toBeNull();
  const evidence = (brand: string, confirmed: MerchantEvidence["confirmed"]): MerchantEvidence => ({
    brand,
    name: brand,
    confirmed,
    kind: "retail",
    confidence: 1,
  });
  for (const label of ["own", "people", null] as const) {
    expect(merchantPolicy([evidence("A", label), evidence("B", label)])("C", "retail")).toBe(
      "shopping",
    );
  }
  const votes = [evidence("A", "gifts"), evidence("B", "gifts")];
  expect(merchantPolicy(votes)("C", "retail")).toBe("gifts");
  expect(merchantPolicy(votes)("A", "retail")).toBe("shopping");
  expect(merchantPolicy([...votes, evidence("D", "food")])("C", "retail")).toBe("shopping");
});
