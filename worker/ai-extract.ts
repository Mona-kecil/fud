import { z } from "zod";
import { suggestGroup } from "../domain/groupSuggestion";
import { groups, type GroupId } from "../domain/groups";
import type { DraftInput } from "../domain/ingestion";
import { payeeKey } from "../domain/payee";
import { validateToday } from "../domain/spendingRules";
import type { Env } from "./env";
import { HttpError } from "./errors";

export const CLEF_MODEL = "@cf/cloudflare/clef-flash";
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_CLEF_CONFIDENCE = 0.5;

const CLEF_CRITERIA: Record<Exclude<GroupId, "own"> | "unknown", string> = {
  food: "Food & drink (restaurants, cafes, warung, bakeries, coffee, street food)",
  groceries: "Groceries (supermarkets, minimarkets, fresh produce, household food staples)",
  transport: "Transport (ride-hailing, fuel, tolls, parking, commuter transit)",
  shopping: "Shopping (clothing, electronics, marketplaces, retail goods)",
  personal: "Personal care (barbershop, salon, skincare, laundry, gym)",
  entertainment: "Entertainment (cinema, games, concerts, hobbies, recreation)",
  subscriptions: "Subscriptions (recurring SaaS, streaming, cloud, memberships)",
  bills: "Bills & utilities (electricity PLN, water, internet, mobile post-paid)",
  rent: "Rent & housing (monthly rent, kos, apartment maintenance, mortgage)",
  insurance: "Insurance (health, life, vehicle, property insurance premiums)",
  health: "Health (clinics, pharmacies, hospitals, dentists, doctors)",
  travel: "Travel (flights, hotels, intercity trains, vacation bookings)",
  education: "Education (courses, tuition, books, schools, training)",
  gifts: "Gifts & donations (charity, zakat, gifts, flowers)",
  fees: "Fees & taxes (bank admin fees, government taxes, duties)",
  wallets: "Cash & e-wallets (ATM cash, top-ups to GoPay, OVO, Dana, ShopeePay)",
  people: "People (transfers or payments to an individual person's name)",
  other: "Other clear business category that fits none of the groups above",
  unknown: "Unknown or generic business name with not enough evidence to pick a category",
};

const spendingGroups = groups.filter(({ id }) => id !== "own");
const spendingGroupIds = spendingGroups.map(({ id }) => id) as [
  Exclude<GroupId, "own">,
  ...Exclude<GroupId, "own">[],
];
const spendingGroupSchema = z.enum(spendingGroupIds);
export type SpendingGroupId = z.infer<typeof spendingGroupSchema>;

const geminiExtractionSchema = z.object({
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
  suggestedGroupId: spendingGroupSchema.nullable().optional(),
  paymentMethod: z.string().trim().min(1).max(80).nullable().optional(),
  notes: z.string().trim().min(1).max(240).nullable().optional(),
  reference: z.string().trim().min(1).max(160).nullable().optional(),
});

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
  env: Pick<Env, "GEMINI_API_KEY" | "GEMINI_MODEL">,
  media: { bytes: Uint8Array; mimeType: string; kind: "voice" | "receipt_image" },
  options: { jakartaToday: string; fetchImpl?: typeof fetch },
): Promise<DraftInput> {
  if (!env.GEMINI_API_KEY) throw new HttpError(503, "Media extraction is not configured.");
  validateToday(options.jakartaToday);
  const model = env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const groupList = spendingGroups.map(({ id, label }) => `${id} (${label})`).join(", ");
  const prompt = [
    "Extract one financial transaction from this Indonesian or English voice note, receipt photo, or PDF invoice.",
    `Reference date in Asia/Jakarta (WIB): ${options.jakartaToday}. Resolve relative dates like "hari ini" or "kemarin" against this date; if no date is spoken or printed, return "${options.jakartaToday}".`,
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
          amount: { type: "NUMBER", nullable: true },
          currency: { type: "STRING", nullable: true },
          direction: { type: "STRING", enum: ["debit", "credit"], nullable: true },
          counterparty: { type: "STRING", nullable: true },
          occurredDate: { type: "STRING", nullable: true },
          suggestedGroupId: { type: "STRING", enum: spendingGroupIds, nullable: true },
          paymentMethod: { type: "STRING", nullable: true },
          notes: { type: "STRING", nullable: true },
          reference: { type: "STRING", nullable: true },
        },
        required: ["amount", "counterparty"],
      },
    },
  };

  const caller = options.fetchImpl ?? fetch;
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
  const extracted = geminiExtractionSchema.safeParse(parsedJson);
  if (!extracted.success || extracted.data.amount === null || extracted.data.counterparty === null)
    throw new HttpError(422, "Could not read amount and counterparty from media.");

  const amountMinor = Math.round(extracted.data.amount * 100);
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0)
    throw new HttpError(422, "Extracted amount is invalid.");

  return {
    kind: media.kind,
    amountMinor,
    currency: extracted.data.currency ?? "IDR",
    direction: extracted.data.direction ?? "debit",
    counterparty: extracted.data.counterparty,
    occurredDate: normalizeDate(extracted.data.occurredDate, options.jakartaToday),
    suggestedGroupId: extracted.data.suggestedGroupId ?? null,
    suggestionSource: extracted.data.suggestedGroupId ? "gemini" : null,
    paymentMethod: extracted.data.paymentMethod ?? null,
    notes: extracted.data.notes ?? null,
    confidence: null,
    reference: extracted.data.reference ?? null,
  };
}

const clefChoiceEntry = z.object({
  choice: z.string().optional(),
  value: z.string().optional(),
  label: z.string().optional(),
  confidence: z.number().min(0).max(1).optional(),
  probability: z.number().min(0).max(1).optional(),
  probabilities: z.record(z.string(), z.number().min(0).max(1)).optional(),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseClefGroupResponse(
  raw: unknown,
  minConfidence = DEFAULT_CLEF_CONFIDENCE,
): { groupId: SpendingGroupId; confidence: number } | null {
  if (!isRecord(raw)) return null;
  const envelope = isRecord(raw.result) ? raw.result : raw;
  const container =
    (isRecord(envelope.answers) ? envelope.answers : null) ??
    (isRecord(envelope.response) ? envelope.response : null) ??
    envelope;
  const candidate = container.group ?? container;
  const parsed = clefChoiceEntry.safeParse(candidate);
  if (!parsed.success) return null;

  const rawChoice = parsed.data.choice ?? parsed.data.value ?? parsed.data.label;
  let chosenKey: string | undefined = rawChoice?.split(":")[0]?.trim();
  const probs = parsed.data.probabilities;
  // Clef's `confidence` is normalized entropy across 16 options; prefer the chosen option's probability.
  let confidence =
    (chosenKey && probs && typeof probs[chosenKey] === "number" ? probs[chosenKey] : undefined) ??
    parsed.data.probability ??
    parsed.data.confidence;

  if ((!chosenKey || confidence === undefined) && probs) {
    let bestKey: string | undefined;
    let bestProb = -1;
    for (const [key, prob] of Object.entries(probs)) {
      if (prob > bestProb) {
        bestKey = key;
        bestProb = prob;
      }
    }
    if (bestKey !== undefined && bestProb >= 0) {
      chosenKey = chosenKey ?? bestKey.split(":")[0]?.trim();
      confidence = confidence ?? bestProb;
    }
  }
  if (
    !chosenKey ||
    chosenKey === "unknown" ||
    confidence === undefined ||
    confidence < minConfidence
  )
    return null;
  const validated = spendingGroupSchema.safeParse(chosenKey);
  if (!validated.success) return null;
  return { groupId: validated.data, confidence };
}

type WorkersAiRunner = {
  run: (model: string, input: Record<string, unknown>) => Promise<unknown>;
};

type ClefContext = {
  notes?: string | null;
  paymentMethod?: string | null;
  amountMinor?: number;
  currency?: string;
  minConfidence?: number;
};

// Throws when the model call fails, so a caller can tell an outage from an abstention.
export async function askClefForGroup(
  env: Pick<Env, "AI">,
  counterparty: string,
  context: ClefContext = {},
): Promise<{ groupId: SpendingGroupId; confidence: number } | null> {
  if (!env.AI) return null;
  const ai = env.AI as unknown as WorkersAiRunner;
  const state = {
    counterparty: counterparty.trim(),
    ...(context.notes ? { notes: context.notes } : {}),
    ...(context.paymentMethod ? { paymentMethod: context.paymentMethod } : {}),
    ...(context.amountMinor !== undefined ? { amountMinor: context.amountMinor } : {}),
    ...(context.currency ? { currency: context.currency } : {}),
  };
  const raw = await ai.run(CLEF_MODEL, {
    model: "clef-flash",
    state,
    questions: {
      group: {
        type: "choice",
        instructions:
          "Classify this merchant into the single best personal finance spending group, or pick unknown if ambiguous.",
        criteria: CLEF_CRITERIA,
      },
    },
  });
  return parseClefGroupResponse(raw, context.minConfidence ?? DEFAULT_CLEF_CONFIDENCE);
}

export async function suggestGroupWithClef(
  env: Pick<Env, "AI">,
  counterparty: string,
  context: ClefContext = {},
): Promise<{ groupId: SpendingGroupId; confidence: number } | null> {
  try {
    return await askClefForGroup(env, counterparty, context);
  } catch {
    return null;
  }
}

export async function resolveGroupSuggestion(
  env: Pick<Env, "AI">,
  counterparty: string,
  payees: ReadonlyMap<string, GroupId>,
  context: {
    notes?: string | null;
    paymentMethod?: string | null;
    amountMinor?: number;
    currency?: string;
    allowOwn?: boolean;
  } = {},
): Promise<{
  payeeKey: string;
  groupId: GroupId | null;
  source: "deterministic" | "clef" | "none";
  confidence: number | null;
}> {
  const key = payeeKey(counterparty);
  const existing = payees.get(key) ?? null;
  if (existing !== null) {
    if (!context.allowOwn && existing === "own")
      return { payeeKey: key, groupId: null, source: "none", confidence: null };
    return { payeeKey: key, groupId: existing, source: "deterministic", confidence: 1 };
  }
  const deterministic = suggestGroup(key, payees);
  if (deterministic !== null) {
    return { payeeKey: key, groupId: deterministic, source: "deterministic", confidence: 1 };
  }
  const clef = await suggestGroupWithClef(env, counterparty, context);
  if (clef !== null) {
    return {
      payeeKey: key,
      groupId: clef.groupId,
      source: "clef",
      confidence: clef.confidence,
    };
  }
  return { payeeKey: key, groupId: null, source: "none", confidence: null };
}
