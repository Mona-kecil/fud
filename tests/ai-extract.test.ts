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
  expect(result).toEqual({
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
  });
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
                  amount: 27500,
                  counterparty: "Grand Indonesia",
                  occurredDate: "not-a-date",
                }),
              },
            ],
          },
        },
      ],
    });

  const fallback = await extractWithGemini(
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
        { content: { parts: [{ text: JSON.stringify({ amount: null, counterparty: null }) }] } },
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

function stubbed(extraction: object): typeof fetch {
  return async () =>
    Response.json({
      candidates: [
        {
          content: {
            parts: [
              { text: JSON.stringify({ amount: 38000, counterparty: "Alfamart", ...extraction }) },
            ],
          },
        },
      ],
    });
}

async function extract(extraction: object, receivedAt = Date.parse("2026-12-16T10:23:45+07:00")) {
  let body = "";
  const inner = stubbed(extraction);
  const fetchImpl: typeof fetch = async (input, init) => {
    body = String(init?.body);
    return inner(input, init);
  };
  const result = await extractWithGemini(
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
  expect(JSON.parse(body).generationConfig.responseSchema.properties.occurredTime).toEqual({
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
