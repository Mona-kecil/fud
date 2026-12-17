// @vitest-environment node
import { expect, test } from "vitest";
import { extractWithGemini } from "../worker/ai-extract";

test("extractWithGemini sends key in header, parses Indonesian extraction, and converts rupiah to hundredths", async () => {
  let capturedUrl = "";
  let capturedKey = "";
  const fetchImpl: typeof fetch = async (input, init) => {
    capturedUrl = String(input);
    const headers = new Headers(init?.headers);
    capturedKey = headers.get("x-goog-api-key") ?? "";
    return Response.json({
      candidates: [
        {
          content: {
            parts: [
              {
                text: JSON.stringify({
                  transactions: [
                    {
                      amount: 64000,
                      currency: "IDR",
                      direction: "debit",
                      counterparty: "GrabCar",
                      occurredDate: "2026-09-10",
                      occurredTime: null,
                      suggestedGroupId: "transport",
                      paymentMethod: "QRIS",
                      notes: "Sudirman ke Kemang",
                      reference: null,
                    },
                  ],
                }),
              },
            ],
          },
        },
      ],
    });
  };

  const receivedAt = Date.parse("2026-09-10T08:15:30+07:00");
  const result = await extractWithGemini(
    { GEMINI_API_KEY: "fixture-secret-key" },
    { bytes: new Uint8Array([1, 2, 3, 4]), mimeType: "audio/ogg", kind: "voice" },
    { jakartaToday: "2026-09-10", receivedAt, fetchImpl },
  );

  expect(capturedUrl).toContain("gemini-3.5-flash-lite:generateContent");
  expect(capturedUrl).not.toContain("fixture-secret-key");
  expect(capturedKey).toBe("fixture-secret-key");
  expect(result.skipped).toEqual([]);
  expect(result.drafts).toEqual([
    {
      kind: "voice",
      amountMinor: 6_400_000,
      currency: "IDR",
      direction: "debit",
      counterparty: "GrabCar",
      occurredDate: "2026-09-10",
      occurredTime: null,
      occurredAt: receivedAt,
      suggestedGroupId: "transport",
      suggestionSource: "gemini",
      paymentMethod: "QRIS",
      notes: "Sudirman ke Kemang",
      confidence: null,
      reference: null,
    },
  ]);
});

test("extractWithGemini falls back to jakartaToday for invalid dates and rejects unreadable totals", async () => {
  const fallbackFetch: typeof fetch = async () =>
    Response.json({
      candidates: [
        {
          content: {
            parts: [
              {
                text: JSON.stringify({
                  transactions: [
                    { amount: 27500, counterparty: "Grand Indonesia", occurredDate: "not-a-date" },
                  ],
                }),
              },
            ],
          },
        },
      ],
    });

  const {
    drafts: [fallback],
  } = await extractWithGemini(
    { GEMINI_API_KEY: "fixture-key" },
    { bytes: new Uint8Array([9]), mimeType: "image/jpeg", kind: "receipt_image" },
    { jakartaToday: "2026-09-10", fetchImpl: fallbackFetch },
  );
  expect(fallback.occurredDate).toBe("2026-09-10");
  expect(fallback.currency).toBe("IDR");
  expect(fallback.amountMinor).toBe(2_750_000);

  const emptyFetch: typeof fetch = async () =>
    Response.json({
      candidates: [
        {
          content: {
            parts: [
              { text: JSON.stringify({ transactions: [{ amount: null, counterparty: null }] }) },
            ],
          },
        },
      ],
    });
  await expect(
    extractWithGemini(
      { GEMINI_API_KEY: "fixture-key" },
      { bytes: new Uint8Array([9]), mimeType: "image/jpeg", kind: "receipt_image" },
      { jakartaToday: "2026-09-10", fetchImpl: emptyFetch },
    ),
  ).rejects.toThrow(/amount and counterparty/i);
});

function replying(transactions: object[]): typeof fetch {
  return async () =>
    Response.json({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ transactions }) }] } }],
    });
}

function stubbed(extraction: object): typeof fetch {
  return replying([{ amount: 38000, counterparty: "Alfamart", ...extraction }]);
}

async function extract(extraction: object, receivedAt = Date.parse("2026-12-16T10:23:45+07:00")) {
  let body = "";
  const inner = stubbed(extraction);
  const fetchImpl: typeof fetch = async (input, init) => {
    body = String(init?.body);
    return inner(input, init);
  };
  const {
    drafts: [result],
  } = await extractWithGemini(
    { GEMINI_API_KEY: "fixture-key" },
    { bytes: new Uint8Array([9]), mimeType: "image/jpeg", kind: "receipt_image" },
    { jakartaToday: "2026-12-16", receivedAt, fetchImpl },
  );
  return { result, body };
}

test("a receipt time is kept on the receipt's date", async () => {
  const { result, body } = await extract({ occurredDate: "2024-07-18", occurredTime: "08:49" });
  expect(result.occurredTime).toBe("08:49");
  expect(result.occurredAt).toBe(Date.parse("2024-07-18T08:49:00+07:00"));
  expect(
    JSON.parse(body).generationConfig.responseSchema.properties.transactions.items.properties
      .occurredTime,
  ).toEqual({
    type: "STRING",
    nullable: true,
  });
});

test("no time today takes the received time, no time on another day takes noon", async () => {
  const receivedAt = Date.parse("2026-12-16T10:23:45+07:00");
  const today = await extract({ occurredDate: "2026-12-16", occurredTime: null }, receivedAt);
  expect(today.result.occurredAt).toBe(receivedAt);

  const missing = await extract({}, receivedAt);
  expect(missing.result.occurredDate).toBe("2026-12-16");
  expect(missing.result.occurredAt).toBe(receivedAt);

  const past = await extract({ occurredDate: "2026-12-10" }, receivedAt);
  expect(past.result.occurredAt).toBe(Date.parse("2026-12-10T12:00:00+07:00"));
});

test("an invalid extracted time counts as no time", async () => {
  const receivedAt = Date.parse("2026-12-16T10:23:45+07:00");
  for (const occurredTime of ["25:61", "pagi", "7 PM", ""]) {
    const { result } = await extract({ occurredDate: "2026-12-16", occurredTime }, receivedAt);
    expect(result.occurredTime).toBeNull();
    expect(result.occurredAt).toBe(receivedAt);
  }
});

const voice = { bytes: new Uint8Array([9]), mimeType: "audio/ogg", kind: "voice" } as const;
const photo = {
  bytes: new Uint8Array([9]),
  mimeType: "image/jpeg",
  kind: "receipt_image",
} as const;
const options = { jakartaToday: "2026-12-16" };

test("a voice note with three payments returns three drafts in the order spoken", async () => {
  const { drafts, skipped } = await extractWithGemini({ GEMINI_API_KEY: "fixture-key" }, voice, {
    ...options,
    fetchImpl: replying([
      { amount: 25000, counterparty: "Kopi" },
      { amount: 5000, counterparty: "Parkir" },
      { amount: 50000, counterparty: "Bensin" },
    ]),
  });
  expect(drafts.map(({ counterparty, amountMinor }) => [counterparty, amountMinor])).toEqual([
    ["Kopi", 2_500_000],
    ["Parkir", 500_000],
    ["Bensin", 5_000_000],
  ]);
  expect(drafts.every(({ kind }) => kind === "voice")).toBe(true);
  expect(skipped).toEqual([]);
});

test("an item without an amount is skipped and the others become drafts", async () => {
  const { drafts, skipped } = await extractWithGemini({ GEMINI_API_KEY: "fixture-key" }, voice, {
    ...options,
    fetchImpl: replying([
      { amount: 25000, counterparty: "Kopi" },
      { amount: null, counterparty: "Parkir" },
      { amount: 50000, counterparty: null },
      { amount: 0.001, counterparty: "Permen" },
    ]),
  });
  expect(drafts.map(({ counterparty }) => counterparty)).toEqual(["Kopi"]);
  expect(skipped).toEqual([
    { counterparty: "Parkir", reason: "Missing amount." },
    { counterparty: null, reason: "Missing counterparty." },
    { counterparty: "Permen", reason: "Invalid amount." },
  ]);
});

test("a voice note with no readable payment is refused", async () => {
  await expect(
    extractWithGemini({ GEMINI_API_KEY: "fixture-key" }, voice, {
      ...options,
      fetchImpl: replying([
        { amount: null, counterparty: "Kopi" },
        { amount: 5000, counterparty: null },
      ]),
    }),
  ).rejects.toMatchObject({ status: 422 });
});

test("a receipt refuses a reply with two transactions", async () => {
  await expect(
    extractWithGemini({ GEMINI_API_KEY: "fixture-key" }, photo, {
      ...options,
      fetchImpl: replying([
        { amount: 25000, counterparty: "Kopi" },
        { amount: 5000, counterparty: "Parkir" },
      ]),
    }),
  ).rejects.toMatchObject({
    status: 502,
    message: "Media extractor returned an unreadable response.",
  });
});

test("the schema sent to Gemini sets no array length limit", async () => {
  for (const media of [voice, photo]) {
    let body = "";
    const inner = replying([{ amount: 25000, counterparty: "Kopi" }]);
    await extractWithGemini({ GEMINI_API_KEY: "fixture-key" }, media, {
      ...options,
      fetchImpl: async (input, init) => {
        body = String(init?.body);
        return inner(input, init);
      },
    });
    expect(
      JSON.parse(body).generationConfig.responseSchema.properties.transactions,
    ).not.toHaveProperty("maxItems");
  }
});

test("a voice note with more than twenty payments is refused as unreadable", async () => {
  const many = Array.from({ length: 21 }, (_, index) => ({
    amount: 1000 + index,
    counterparty: "Toko",
  }));
  await expect(
    extractWithGemini({ GEMINI_API_KEY: "fixture-key" }, voice, {
      ...options,
      fetchImpl: replying(many),
    }),
  ).rejects.toMatchObject({ status: 502 });
});
