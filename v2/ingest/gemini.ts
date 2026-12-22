import { Clock, Effect, Schema, type Context, type Duration } from "effect";
import { Direction, Party, type ExtractedItem } from "../core/model.ts";
import { Ai, AiUnavailable, AiUnreadable, type ExtractInput } from "../core/services.ts";
import { emailPrompt, PROMPT_VERSION, responseSchema } from "./prompt.ts";

export const GEMINI_MODEL = "gemini-3.8-flash";

const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

/** `fetch`, or the egress Worker's binding. */
export type GeminiFetch = (url: string, init: RequestInit) => Promise<Response>;

const Text = Schema.optionalKey(Schema.NullOr(Schema.String));

const Answer = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      amountText: Schema.String.check(Schema.isPattern(/\S/)),
      feeText: Text,
      totalText: Text,
      statedIdrText: Text,
      dateText: Text,
      timeText: Text,
      direction: Direction,
      parties: Schema.Array(Party),
      accountText: Text,
      referenceText: Text,
      bankTransfer: Schema.Boolean,
      suggestedCategoryId: Text,
      categorySure: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
      itemText: Text,
      note: Text,
    }),
  ),
});

const Envelope = Schema.Struct({
  promptFeedback: Schema.optionalKey(Schema.Struct({ blockReason: Text })),
  candidates: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        finishReason: Text,
        content: Schema.optionalKey(
          Schema.Struct({
            parts: Schema.optionalKey(Schema.Array(Schema.Struct({ text: Text }))),
          }),
        ),
      }),
    ),
  ),
});

const Failure = Schema.Struct({
  error: Schema.Struct({ status: Text, message: Text }),
});

const decodeAnswer = Schema.decodeUnknownOption(Schema.fromJsonString(Answer));
const decodeEnvelope = Schema.decodeUnknownOption(Schema.fromJsonString(Envelope));
const decodeFailure = Schema.decodeUnknownOption(Schema.fromJsonString(Failure));

const written = (value: string | null | undefined) => (value?.trim() ? value : null);

function itemOf(
  raw: (typeof Answer.Type)["items"][number],
  offered: ReadonlySet<string>,
): ExtractedItem {
  const picked = written(raw.suggestedCategoryId);
  const suggestedCategoryId = picked !== null && offered.has(picked) ? picked : null;
  return {
    amountText: raw.amountText,
    feeText: written(raw.feeText),
    totalText: written(raw.totalText),
    statedIdrText: written(raw.statedIdrText),
    dateText: written(raw.dateText),
    timeText: written(raw.timeText),
    direction: raw.direction,
    parties: raw.parties.filter((party) => written(party.text) !== null),
    accountText: written(raw.accountText),
    referenceText: written(raw.referenceText),
    bankTransfer: raw.bankTransfer,
    suggestedCategoryId,
    categorySure: suggestedCategoryId !== null && raw.categorySure === true,
    itemText: written(raw.itemText),
    note: written(raw.note),
  };
}

const unreadable = (reason: AiUnreadable["reason"]) => Effect.fail(new AiUnreadable({ reason }));

const unavailable = (
  reason: AiUnavailable["reason"],
  httpStatus: number | null = null,
  googleStatus: string | null = null,
) => new AiUnavailable({ reason, httpStatus, googleStatus });

// Google answers 400 INVALID_ARGUMENT for a bad key, a bad schema and a bad input alike.
// Only its message tells them apart. An unknown 400 counts as ours, so a broken setup stops
// the run and no email is written off as unreadable.
const namesTheInput = /input token|token count|payload size|\bcontents\b/i;

function failed(httpStatus: number, body: string) {
  const error = decodeFailure(body);
  const detail = error._tag === "Some" ? error.value.error : undefined;
  const word = detail?.status;
  const googleStatus = typeof word === "string" && /^[A-Z_]{1,40}$/.test(word) ? word : null;
  const aboutInput =
    httpStatus === 413 ||
    (httpStatus === 400 &&
      googleStatus === "INVALID_ARGUMENT" &&
      namesTheInput.test(detail?.message ?? ""));
  return aboutInput
    ? unreadable("badInput")
    : Effect.fail(unavailable("http", httpStatus, googleStatus));
}

/** The items in a 200 answer. */
const read = (body: string, offered: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const envelope = decodeEnvelope(body);
    if (envelope._tag === "None") return yield* Effect.fail(unavailable("badResponse", 200));
    const { promptFeedback, candidates } = envelope.value;
    if (promptFeedback?.blockReason) return yield* unreadable("refused");
    const candidate = candidates?.[0];
    if (!candidate) return yield* Effect.fail(unavailable("badResponse", 200));
    if (candidate.finishReason === "MAX_TOKENS") return yield* unreadable("cutShort");
    if (candidate.finishReason && candidate.finishReason !== "STOP")
      return yield* unreadable("refused");
    const text = (candidate.content?.parts ?? []).map((part) => part.text ?? "").join("");
    const answer = decodeAnswer(text);
    if (answer._tag === "None") return yield* unreadable("unparseable");
    return answer.value.items.map((raw) => itemOf(raw, offered));
  });

/** `Ai` over Gemini. It does not retry: the queue does. */
export function geminiAi(options: {
  readonly fetch: GeminiFetch;
  readonly apiKey: string;
  readonly timeout?: Duration.Input;
}): Context.Service.Shape<typeof Ai> {
  const extract = (input: ExtractInput) =>
    Effect.gen(function* () {
      const ids = input.categories.map((category) => category.id);
      const response = yield* Effect.tryPromise({
        try: async (signal) => {
          const reply = await options.fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": options.apiKey },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [{ text: emailPrompt(input) }] }],
              generationConfig: {
                temperature: 0,
                // This model answers 400 to MINIMAL.
                thinkingConfig: { thinkingLevel: "LOW" },
                responseMimeType: "application/json",
                responseSchema: responseSchema(ids),
              },
            }),
            signal,
          });
          return { ok: reply.ok, status: reply.status, body: await reply.text() };
        },
        catch: () => unavailable("network"),
      }).pipe(
        Effect.timeoutOrElse({
          duration: options.timeout ?? "60 seconds",
          orElse: () => Effect.fail(unavailable("timeout")),
        }),
      );
      if (!response.ok) return yield* failed(response.status, response.body);
      const items = yield* read(response.body, new Set(ids));
      return {
        model: `gemini@${GEMINI_MODEL}` as const,
        promptVersion: PROMPT_VERSION,
        extractedAt: yield* Clock.currentTimeMillis,
        items,
      };
    });
  return { extract };
}
