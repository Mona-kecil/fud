import { z } from "zod";
import { groups, type GroupId } from "../domain/groups";
import { parseClockTime, resolveOccurredAt, type DraftInput } from "../domain/ingestion";
import { validateToday } from "../domain/spendingRules";
import type { Env } from "./env";
import { HttpError } from "./errors";
import { geminiErrorStatus, geminiFetch } from "./gemini";

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

const spendingGroups = groups.filter(({ id }) => id !== "own");
const spendingGroupIds = spendingGroups.map(({ id }) => id) as [
  Exclude<GroupId, "own">,
  ...Exclude<GroupId, "own">[],
];
const spendingGroupSchema = z.enum(spendingGroupIds);

const geminiItemSchema = z.object({
  amount: z.number().positive().nullable(),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/)
    .nullable()
    .optional(),
  direction: z.enum(["debit", "credit"]).nullable().optional(),
  counterparty: z.string().trim().min(1).max(200).nullable(),
  occurredDate: z.string().trim().nullable().optional(),
  occurredTime: z.string().trim().nullable().optional(),
  suggestedGroupId: spendingGroupSchema.nullable().optional(),
  paymentMethod: z.string().trim().min(1).max(80).nullable().optional(),
  notes: z.string().trim().min(1).max(240).nullable().optional(),
  reference: z.string().trim().min(1).max(160).nullable().optional(),
});

type MediaKind = "voice" | "receipt_image";

const mediaExtraction = {
  voice: {
    maxItems: 20,
    instruction:
      "List every separate payment the person mentions, one item each, in the order spoken, at most 20. One purchase stays one item. Do not split one payment into its parts. When no merchant is named, set counterparty to what was paid for, such as Kopi or Parkir.",
  },
  receipt_image: {
    maxItems: 1,
    instruction:
      "Return exactly one transaction for the whole receipt or invoice. Never split line items.",
  },
} satisfies Record<MediaKind, { maxItems: number; instruction: string }>;

const geminiResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z.object({
          parts: z.array(z.object({ text: z.string().optional() })),
        }),
      }),
    )
    .min(1),
});

type Skipped = { counterparty: string | null; reason: string };

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function normalizeDate(candidate: string | null | undefined, fallback: string): string {
  if (!candidate) return fallback;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(candidate.trim());
  if (!match) return fallback;
  try {
    validateToday(match[1]);
    return match[1];
  } catch {
    return fallback;
  }
}

export async function extractWithGemini(
  env: Pick<Env, "GEMINI_API_KEY" | "GEMINI_MODEL" | "GEMINI_EGRESS">,
  media: { bytes: Uint8Array; mimeType: string; kind: MediaKind },
  options: { jakartaToday: string; receivedAt?: number; fetchImpl?: typeof fetch },
): Promise<{ drafts: [DraftInput, ...DraftInput[]]; skipped: Skipped[] }> {
  const receivedAt = options.receivedAt ?? Date.now();
  if (!env.GEMINI_API_KEY) throw new HttpError(503, "Media extraction is not configured.");
  validateToday(options.jakartaToday);
  const rule = mediaExtraction[media.kind];
  const model = env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const groupList = spendingGroups.map(({ id, label }) => `${id} (${label})`).join(", ");
  const prompt = [
    "Extract financial transactions from this Indonesian or English voice note, receipt photo, or PDF invoice.",
    rule.instruction,
    `Reference date in Asia/Jakarta (WIB): ${options.jakartaToday}. Resolve relative dates like "hari ini" or "kemarin" against this date; if no date is spoken or printed, return "${options.jakartaToday}".`,
    'Return occurredTime as 24-hour HH:MM (e.g. "08:49", "19:30") when the receipt or invoice prints a time or the voice note states one ("jam 7 pagi" is "07:00"). Return null when no time is printed or spoken. Never guess a time.',
    "Return amount in major currency units (e.g. 45000 for Rp 45.000, not hundredths). Default currency to IDR and direction to debit unless a refund/credit/income is clear.",
    "For ride-hailing or transport trips (Grab, GrabCar, Gojek, Bluebird), set counterparty to the transport brand (e.g. GrabCar), never the pickup or destination street name.",
    `Optionally pick suggestedGroupId from: ${groupList}. Return null if uncertain.`,
    "Return null for any field not present in the media.",
  ].join("\n");

  const payload = {
    contents: [
      {
        role: "user",
        parts: [
          { text: prompt },
          {
            inlineData: {
              mimeType: media.mimeType,
              data: bytesToBase64(media.bytes),
            },
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0,
      thinkingConfig: { thinkingLevel: "MINIMAL" },
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          transactions: {
            type: "ARRAY",
            // Gemini refuses maxItems 20 on this item shape as "too many states". Zod enforces the limit.
            minItems: 1,
            items: {
              type: "OBJECT",
              properties: {
                amount: { type: "NUMBER", nullable: true },
                currency: { type: "STRING", nullable: true },
                direction: { type: "STRING", enum: ["debit", "credit"], nullable: true },
                counterparty: { type: "STRING", nullable: true },
                occurredDate: { type: "STRING", nullable: true },
                occurredTime: { type: "STRING", nullable: true },
                suggestedGroupId: { type: "STRING", enum: spendingGroupIds, nullable: true },
                paymentMethod: { type: "STRING", nullable: true },
                notes: { type: "STRING", nullable: true },
                reference: { type: "STRING", nullable: true },
              },
              required: ["amount", "counterparty"],
            },
          },
        },
        required: ["transactions"],
      },
    },
  };

  const caller =
    options.fetchImpl ?? ((url: string, init: RequestInit) => geminiFetch(env, url, init));
  let response: Response;
  try {
    response = await caller(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": env.GEMINI_API_KEY,
      },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new HttpError(502, "Media extractor could not be reached. Try again.");
  }
  if (!response.ok) {
    console.error(
      `fud_media_extract_failed http_${response.status}_${await geminiErrorStatus(response)}`,
    );
    throw new HttpError(response.status === 429 ? 429 : 502, "Media extractor failed. Try again.");
  }
  let parsedJson: unknown;
  try {
    const outer = geminiResponseSchema.parse(await response.json());
    const text = outer.candidates[0].content.parts
      .map((part) => part.text ?? "")
      .join("")
      .trim();
    parsedJson = JSON.parse(text);
  } catch {
    throw new HttpError(502, "Media extractor returned an unreadable response.");
  }
  const extracted = z
    .object({ transactions: z.array(geminiItemSchema).min(1).max(rule.maxItems) })
    .safeParse(parsedJson);
  if (!extracted.success)
    throw new HttpError(502, "Media extractor returned an unreadable response.");

  const drafts: DraftInput[] = [];
  const skipped: Skipped[] = [];
  for (const item of extracted.data.transactions) {
    if (item.amount === null) {
      skipped.push({ counterparty: item.counterparty, reason: "Missing amount." });
      continue;
    }
    if (item.counterparty === null) {
      skipped.push({ counterparty: null, reason: "Missing counterparty." });
      continue;
    }
    const amountMinor = Math.round(item.amount * 100);
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
      skipped.push({ counterparty: item.counterparty, reason: "Invalid amount." });
      continue;
    }

    const occurredDate = normalizeDate(item.occurredDate, options.jakartaToday);
    const occurredTime = parseClockTime(item.occurredTime);
    drafts.push({
      kind: media.kind,
      amountMinor,
      currency: item.currency ?? "IDR",
      direction: item.direction ?? "debit",
      counterparty: item.counterparty,
      occurredDate,
      occurredTime,
      occurredAt: resolveOccurredAt({ date: occurredDate, time: occurredTime, receivedAt }),
      suggestedGroupId: item.suggestedGroupId ?? null,
      suggestionSource: item.suggestedGroupId ? "gemini" : null,
      paymentMethod: item.paymentMethod ?? null,
      notes: item.notes ?? null,
      confidence: null,
      reference: item.reference ?? null,
    });
  }
  const [first, ...rest] = drafts;
  if (!first) throw new HttpError(422, "Could not read amount and counterparty from media.");
  return { drafts: [first, ...rest], skipped };
}
