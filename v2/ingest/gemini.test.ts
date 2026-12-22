import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { Cause, Effect, Exit, Schema } from "effect";
import { describe, expect, test } from "vitest";
import { ExtractedItem } from "../core/model.ts";
import { AiUnavailable, AiUnreadable, type ExtractInput } from "../core/services.ts";
import { geminiAi, type GeminiFetch } from "./gemini.ts";
import { redact } from "./redact.ts";

const input: ExtractInput = {
  from: redact("Bank <***@bank.example>"),
  subject: redact("Bukti PROMPT-SENTINEL"),
  receivedAt: Date.parse("2025-09-03T08:10:00+07:00"),
  text: redact("Total IDR 33,000.00 PROMPT-SENTINEL"),
  categories: [
    { id: "food", label: redact("Makan") },
    { id: "bills", label: redact("Tagihan") },
  ],
};

const envelope = (text: string, finishReason = "STOP") =>
  JSON.stringify({ candidates: [{ finishReason, content: { parts: [{ text }] } }] });

const answering =
  (body: string, status = 200): GeminiFetch =>
  async () =>
    new Response(body, { status });

const run = (fetch: GeminiFetch, timeout?: "5 millis") =>
  Effect.runPromise(
    Effect.result(
      geminiAi({ fetch, apiKey: "KEY-SENTINEL", ...(timeout && { timeout }) }).extract(input),
    ),
  );

const failure = async (fetch: GeminiFetch, timeout?: "5 millis") => {
  const result = await run(fetch, timeout);
  if (result._tag !== "Failure") throw new Error("expected a failure");
  return result.failure;
};

const items = async (answer: unknown) => {
  const result = await run(answering(envelope(JSON.stringify(answer))));
  if (result._tag !== "Success") throw result.failure;
  return result.success.items;
};

const copied = [
  "feeText",
  "totalText",
  "statedIdrText",
  "dateText",
  "timeText",
  "accountText",
  "referenceText",
  "itemText",
  "note",
] as const;

/** A nullable field as a model might send it: written, null, blank or left out. */
const field = gen.constantFrom("Rp 5.000", "03 Sep 2025", null, "", "  ", undefined);

const answerItem = gen.record({
  amountText: gen.constantFrom("IDR 33,000.00", "Rp 1"),
  direction: gen.constantFrom("in", "out"),
  bankTransfer: gen.bool(),
  suggestedCategoryId: gen.constantFrom("food", "bills", "own", "made-up", null, "", undefined),
  categorySure: gen.constantFrom(true, false, null, undefined),
  parties: gen.array(
    gen.record({
      text: gen.constantFrom("Toko Awan", "BUDI", "", " "),
      role: gen.constantFrom("payer", "payee", "merchant", "bank", "other"),
    }),
    { maxLength: 3 },
  ),
  copied: gen.tuple(field, field, field, field, field, field, field, field, field),
});

propTest(
  "gemini: a well-formed answer keeps the copied text, and blank, missing or unoffered become null",
  { maxRuns: 300 },
  property(gen.array(answerItem, { maxLength: 3 }), async (answers, cx) => {
    const sent = answers.map(({ copied: values, ...rest }) => ({
      ...rest,
      ...Object.fromEntries(copied.map((name, i) => [name, values[i]])),
    }));
    const got = await items({ items: sent });
    expect(got).toEqual(
      answers.map(({ copied: values, ...rest }) => {
        const offered =
          rest.suggestedCategoryId === "food" || rest.suggestedCategoryId === "bills";
        cx.collect(offered ? "offered category" : "no category");
        return {
          amountText: rest.amountText,
          direction: rest.direction,
          bankTransfer: rest.bankTransfer,
          parties: rest.parties.filter((party) => party.text.trim() !== ""),
          suggestedCategoryId: offered ? rest.suggestedCategoryId : null,
          categorySure: offered && rest.categorySure === true,
          ...Object.fromEntries(
            copied.map((name, i) => [name, values[i]?.trim() ? values[i] : null]),
          ),
        };
      }),
    );
  }).cover("offered category", 10),
);

const scalar = gen.oneOf(
  gen.constant(null),
  gen.bool(),
  gen.int({ min: -5, max: 5 }),
  gen.constantFrom("", " ", "Rp 1", "in", "out", "payee", "food", "__proto__", "constructor"),
  gen.string({ maxLength: 6, charset: "unicode" }),
);
const keys = gen.constantFrom(
  "items",
  "amountText",
  "direction",
  "parties",
  "bankTransfer",
  "text",
  "role",
  "feeText",
  "suggestedCategoryId",
  "categorySure",
  "__proto__",
);
const json = gen.recursive<unknown>(
  scalar,
  (child) =>
    gen.oneOf(
      gen.array(child, { maxLength: 4 }),
      gen.array(gen.tuple(keys, child), { maxLength: 6 }).map((pairs) => Object.fromEntries(pairs)),
    ),
  { maxDepth: 4 },
);

/** Mostly right, with one value swapped for anything: the shapes a decoder is most likely to miss. */
const nearly = gen
  .tuple(
    gen.constantFrom(
      "amountText",
      "direction",
      "parties",
      "bankTransfer",
      "feeText",
      "suggestedCategoryId",
      "categorySure",
      "note",
      "unknownField",
    ),
    json,
  )
  .map(([name, value]) => ({
    items: [{ amountText: "Rp 1", direction: "out", parties: [], bankTransfer: false, [name]: value }],
  }));

const isItem = Schema.is(ExtractedItem);

propTest(
  "gemini: any JSON answer gives valid items or the unreadable error, never a throw",
  { maxRuns: 500 },
  property(gen.oneOf(json, nearly), async (answer, cx) => {
    const result = await run(answering(envelope(JSON.stringify(answer))));
    cx.collect(result._tag);
    if (result._tag === "Success") {
      for (const item of result.success.items) expect(isItem(item)).toBe(true);
    } else expect(result.failure).toMatchObject({ _tag: "AiUnreadable", reason: "unparseable" });
  })
    .cover("Success", 10)
    .cover("Failure", 20),
);

propTest(
  "gemini: any body with any status gives items or a tagged error, never a defect",
  { maxRuns: 300 },
  property(
    gen.oneOf(json.map((value) => JSON.stringify(value)), gen.string({ maxLength: 40 })),
    gen.constantFrom(200, 400, 401, 403, 404, 413, 429, 500, 503),
    async (body, status) => {
      const result = await run(answering(body, status));
      if (result._tag === "Failure")
        expect([AiUnreadable, AiUnavailable].some((kind) => result.failure instanceof kind)).toBe(
          true,
        );
    },
  ),
);

const google = (status: string, message: string) =>
  JSON.stringify({ error: { status, message } });

describe("what failed", () => {
  test.each([
    [429, google("RESOURCE_EXHAUSTED", "Quota exceeded")],
    [500, google("INTERNAL", "oops")],
    [503, "<html>busy</html>"],
    [400, google("INVALID_ARGUMENT", "API key not valid. Please pass a valid API key.")],
    [400, google("INVALID_ARGUMENT", "Invalid JSON payload received at 'generation_config'")],
    [400, google("FAILED_PRECONDITION", "User location is not supported")],
    [401, google("UNAUTHENTICATED", "no")],
    [403, google("PERMISSION_DENIED", "no")],
    [404, google("NOT_FOUND", "no such model")],
  ])("%i %s is our fault or theirs, to retry", async (status, body) => {
    expect(await failure(answering(body, status))).toMatchObject({
      _tag: "AiUnavailable",
      reason: "http",
      httpStatus: status,
    });
  });

  test("Google's status word comes along", async () => {
    expect(
      await failure(answering(google("RESOURCE_EXHAUSTED", "Quota exceeded"), 429)),
    ).toMatchObject({ googleStatus: "RESOURCE_EXHAUSTED" });
  });

  test.each([
    [400, google("INVALID_ARGUMENT", "The input token count exceeds the maximum allowed")],
    [400, google("INVALID_ARGUMENT", "Invalid value at 'contents[0].parts[0]'")],
    [413, "too large"],
  ])("%i %s is about the input", async (status, body) => {
    expect(await failure(answering(body, status))).toMatchObject({
      _tag: "AiUnreadable",
      reason: "badInput",
    });
  });

  test.each([
    [JSON.stringify({ promptFeedback: { blockReason: "SAFETY" } }), "refused"],
    [envelope("", "SAFETY"), "refused"],
    [envelope("", "RECITATION"), "refused"],
    [envelope('{"items":[', "MAX_TOKENS"), "cutShort"],
    [envelope("sorry"), "unparseable"],
    [JSON.stringify({ candidates: [{ finishReason: "STOP" }] }), "unparseable"],
  ])("200 %s is unreadable: %s", async (body, reason) => {
    expect(await failure(answering(body))).toMatchObject({ _tag: "AiUnreadable", reason });
  });

  test.each(["<html>proxy</html>", "{}", '{"candidates":[]}'])(
    "200 %s is not Gemini answering, so try again",
    async (body) => {
      expect(await failure(answering(body))).toMatchObject({
        _tag: "AiUnavailable",
        reason: "badResponse",
      });
    },
  );

  test("a fetch that throws is the network", async () => {
    expect(
      await failure(async () => {
        throw new Error("socket closed");
      }),
    ).toMatchObject({ _tag: "AiUnavailable", reason: "network" });
  });

  test("a fetch that never answers times out and is aborted", async () => {
    let aborted = false;
    const hang: GeminiFetch = (_url, init) =>
      new Promise(() => init.signal?.addEventListener("abort", () => (aborted = true)));
    expect(await failure(hang, "5 millis")).toMatchObject({
      _tag: "AiUnavailable",
      reason: "timeout",
    });
    expect(aborted).toBe(true);
  });

  test.each([
    ["a bad key", answering(google("INVALID_ARGUMENT", "PROMPT-SENTINEL KEY-SENTINEL"), 400)],
    [
      "bad input",
      answering(google("INVALID_ARGUMENT", "input token count of PROMPT-SENTINEL"), 400),
    ],
    ["a status word that echoes", answering(google("PROMPT-SENTINEL", "x"), 500)],
    ["an unparseable answer", answering(envelope("ANSWER-SENTINEL"))],
    ["a wrong shape", answering(envelope('{"items":[{"amountText":"ANSWER-SENTINEL"}]}'))],
    ["a cut answer", answering(envelope('{"items":["ANSWER-SENTINEL"', "MAX_TOKENS"))],
    ["a proxy page", answering("ANSWER-SENTINEL")],
    [
      "a network error",
      (async () => {
        throw new Error("PROMPT-SENTINEL");
      }) as GeminiFetch,
    ],
  ])("the error for %s carries no prompt, answer, key or message", async (_name, fetch) => {
    const exit = await Effect.runPromiseExit(
      geminiAi({ fetch, apiKey: "KEY-SENTINEL" }).extract(input),
    );
    if (!Exit.isFailure(exit)) throw new Error("expected a failure");
    expect(`${Cause.pretty(exit.cause)} ${JSON.stringify(exit.cause)}`).not.toContain("SENTINEL");
  });
});

test("the request carries the key in a header and offers the categories", async () => {
  let sent: { url: string; init: RequestInit } | undefined;
  await run(async (url, init) => {
    sent = { url, init };
    return new Response(envelope('{"items":[]}'));
  });
  const body = JSON.parse(sent!.init.body as string);
  expect(sent!.url).toContain("gemini-3.8-flash:generateContent");
  expect(sent!.url).not.toContain("KEY-SENTINEL");
  expect(new Headers(sent!.init.headers).get("x-goog-api-key")).toBe("KEY-SENTINEL");
  expect(body.contents[0].parts[0].text).toContain("food: Makan\nbills: Tagihan");
  expect(
    body.generationConfig.responseSchema.properties.items.items.properties.suggestedCategoryId.enum,
  ).toEqual(["food", "bills"]);
});
