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

  const result = await extractWithGemini(
    { GEMINI_API_KEY: "fixture-secret-key" },
    { bytes: new Uint8Array([1, 2, 3, 4]), mimeType: "audio/ogg", kind: "voice" },
    { jakartaToday: "2026-09-10", fetchImpl },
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
