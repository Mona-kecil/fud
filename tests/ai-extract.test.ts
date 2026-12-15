// @vitest-environment node
import { expect, test } from "vitest";
import type { GroupId } from "../domain/groups";
import {
  extractWithGemini,
  parseClefGroupResponse,
  resolveGroupSuggestion,
  suggestGroupWithClef,
} from "../worker/ai-extract";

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

test("resolveGroupSuggestion prefers deterministic match and falls back to Clef with confidence gating", async () => {
  let clefCalls = 0;
  const mockAi = {
    run: async (_model: string, _input: Record<string, unknown>) => {
      clefCalls++;
      return {
        response: {
          group: { choice: "food: Food & drink", confidence: 0.84 },
        },
      };
    },
  };
  const payees = new Map<string, GroupId>([["KOPI KENANGAN", "food"]]);

  const deterministic = await resolveGroupSuggestion(
    { AI: mockAi as never },
    "Indomaret Sudirman",
    payees,
  );
  expect(deterministic).toEqual({
    payeeKey: "INDOMARET SUDIRMAN",
    groupId: "groceries",
    source: "deterministic",
    confidence: 1,
  });
  expect(clefCalls).toBe(0);

  const fallback = await resolveGroupSuggestion({ AI: mockAi as never }, "Bakmi GM Plaza", payees);
  expect(fallback).toEqual({
    payeeKey: "BAKMI GM PLAZA",
    groupId: "food",
    source: "clef",
    confidence: 0.84,
  });
  expect(clefCalls).toBe(1);

  expect(
    parseClefGroupResponse({
      response: { group: { choice: "own: My accounts", confidence: 0.99 } },
    }),
  ).toBeNull();
  expect(
    parseClefGroupResponse({ response: { group: { choice: "food", confidence: 0.31 } } }),
  ).toBeNull();
  expect(await suggestGroupWithClef({ AI: undefined }, "Unknown Merchant")).toBeNull();
});
