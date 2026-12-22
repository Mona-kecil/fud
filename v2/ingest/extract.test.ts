import { Effect } from "effect";
import { describe, expect, test } from "vitest";
import { category } from "../core/fixtures.ts";
import { Ai, type ExtractInput } from "../core/services.ts";
import { extract, type Email } from "./extract.ts";

const email: Email = {
  from: "Bank Rekaan <kabar.rahasia@bank.example>",
  subject: "Transfer ke 1234567890",
  receivedAt: 1_000,
  html: "<p>Rekening 9876543210 milik budi@contoh.test</p><p>IDR 33,000.00</p>",
};

const read = async (over: Partial<Email> = {}, categories = [category("food", "spending")]) => {
  const inputs: ExtractInput[] = [];
  const result = await Effect.runPromise(
    Effect.result(
      extract({ ...email, ...over }, categories).pipe(
        Effect.provideService(Ai, {
          extract: (input) => {
            inputs.push(input);
            return Effect.succeed({
              model: "gemini@fake" as const,
              promptVersion: "p",
              extractedAt: 2,
              items: [],
            });
          },
        }),
      ),
    ),
  );
  return { result, inputs };
};

describe("extract", () => {
  test("nothing sensitive reaches the model or leaves with the result", async () => {
    const { result, inputs } = await read();
    const seen = JSON.stringify([inputs, result]);
    for (const secret of ["9876543210", "1234567890", "budi@", "kabar.rahasia", "<p>"])
      expect(seen).not.toContain(secret);
    expect(inputs[0]).toMatchObject({
      from: "Bank Rekaan <***@bank.example>",
      subject: "Transfer ke ******7890",
      text: "Rekening ******3210 milik [email]\nIDR 33,000.00",
      receivedAt: 1_000,
    });
  });

  test("returns the Extraction with the text it is grounded against", async () => {
    const { result, inputs } = await read();
    expect(result).toMatchObject({
      _tag: "Success",
      success: {
        extraction: { model: "gemini@fake" },
        redacted: {
          text: inputs[0]!.text,
          subject: inputs[0]!.subject,
          sender: inputs[0]!.from,
        },
      },
    });
  });

  test("the model sees live categories and never an internal one", async () => {
    const { inputs } = await read({}, [
      category("food", "spending"),
      category("salary", "income"),
      category("own", "internal"),
      { ...category("old", "spending"), archivedAt: 5 },
    ]);
    expect(inputs[0]!.categories.map(({ id }) => id)).toEqual(["food", "salary"]);
  });

  test("plain text serves when the HTML holds no words", async () => {
    const { inputs } = await read({ html: "<img src=x>", text: "IDR 5,000.00" });
    expect(inputs[0]!.text).toBe("IDR 5,000.00");
  });

  test.each([{ html: undefined }, { html: "<style>a{}</style>", text: "  " }])(
    "an email with no usable body is unreadable and costs no call: %j",
    async (body) => {
      const { result, inputs } = await read(body);
      expect(result).toMatchObject({ failure: { _tag: "AiUnreadable", reason: "noBody" } });
      expect(inputs).toEqual([]);
    },
  );
});
