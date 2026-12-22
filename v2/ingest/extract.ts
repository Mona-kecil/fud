import { Effect } from "effect";
import type { Category, Extraction } from "../core/model.ts";
import { Ai, AiUnreadable, type AiError, type Redacted } from "../core/services.ts";
import { htmlToText } from "./html.ts";
import { hide, redact } from "./redact.ts";

export type Email = {
  readonly from: string;
  readonly subject: string;
  readonly receivedAt: number;
  readonly html?: string | undefined;
  readonly text?: string | undefined;
};

export type Extracted = {
  readonly extraction: Extraction;
  /** What `ground` checks the Extraction against. */
  readonly redacted: {
    readonly text: Redacted;
    readonly subject: Redacted;
    readonly sender: Redacted;
  };
};

/**
 * One email, read once. The bodies go in and do not come out. The model reads tags where the
 * long numbers were, and the answer comes back with them filled in.
 * The model sees live categories only, and never an `internal` one: a wrong pick there
 * would hide money from Spent.
 */
export const extract = (
  email: Email,
  categories: ReadonlyArray<Category>,
): Effect.Effect<Extracted, AiError, Ai> =>
  Effect.gen(function* () {
    const body = (email.html ? htmlToText(email.html) : "") || (email.text ?? "");
    if (body.trim() === "") return yield* Effect.fail(new AiUnreadable({ reason: "noBody" }));
    const hidden = hide({ from: email.from, subject: email.subject, text: body });
    const ai = yield* Ai;
    const extraction = yield* ai.extract({
      from: hidden.sender,
      subject: hidden.subject,
      receivedAt: email.receivedAt,
      text: hidden.text,
      categories: categories
        .filter((category) => category.archivedAt === null && category.kind !== "internal")
        .map(({ id, label }) => ({ id, label: redact(label) })),
    });
    const { items, redacted } = hidden.reveal(extraction.items);
    return { extraction: { ...extraction, items }, redacted };
  });
