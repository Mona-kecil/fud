import { z } from "zod";
import { groupId } from "./ai";
import { payeeKey } from "./payee";
import {
  formatCurrency,
  formatDateRange,
  formatDay,
  groupLabels,
  ungroupedLabel,
} from "./reportText";
import { jakartaDate, validateToday } from "./spendingRules";

const sourceKinds = ["voice", "receipt_image", "import", "manual"] as const;
export const sourceKind = z.enum(sourceKinds);

const draftStatuses = ["draft", "committed", "rejected"] as const;
export const draftStatus = z.enum(draftStatuses);
export type DraftStatus = z.infer<typeof draftStatus>;

// "clef" stays readable: committed drafts keep their extraction JSON. Nothing writes it now.
const suggestionSource = z.enum(["deterministic", "clef", "gemini", "owner"]);

const jakartaDateString = z.string().refine((value) => {
  try {
    validateToday(value);
    return true;
  } catch {
    return false;
  }
}, "Use YYYY-MM-DD.");

// 24-hour Jakarta clock time, as an agent or a form sends it.
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM in 24-hour time.");

const currencyCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, "Use a 3-letter currency code.");

export const draftInput = z.strictObject({
  kind: sourceKind.default("manual"),
  amountMinor: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  currency: currencyCode.default("IDR"),
  direction: z.enum(["debit", "credit"]).default("debit"),
  counterparty: z.string().trim().min(1).max(200),
  occurredDate: jakartaDateString,
  occurredTime: clockTime.nullable().optional(),
  occurredAt: z.number().int().min(0).max(8.64e15).optional(),
  suggestedGroupId: groupId.nullable().optional(),
  suggestionSource: suggestionSource.nullable().optional(),
  paymentMethod: z.string().trim().min(1).max(80).nullable().optional(),
  notes: z.string().trim().min(1).max(240).nullable().optional(),
  confidence: z.number().min(0).max(1).nullable().optional(),
  reference: z.string().trim().min(1).max(160).nullable().optional(),
});
export type DraftInput = z.infer<typeof draftInput>;

export const storedDraftPayload = z.object({
  amountMinor: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  currency: currencyCode,
  direction: z.enum(["debit", "credit"]),
  counterparty: z.string().trim().min(1).max(200),
  occurredDate: jakartaDateString,
  // The time the receipt or the Owner stated. Drafts saved before this field have none.
  occurredTime: clockTime.nullable().default(null),
  occurredAt: z.number().int().min(0).max(8.64e15),
  suggestedGroupId: groupId.nullable(),
  suggestionSource: suggestionSource.nullable(),
  paymentMethod: z.string().nullable(),
  notes: z.string().nullable(),
  confidence: z.number().min(0).max(1).nullable(),
  reference: z.string().nullable(),
});
export type StoredDraftPayload = z.infer<typeof storedDraftPayload>;

export const draftUpdateInput = z
  .strictObject({
    id: z.string().uuid(),
    amountMinor: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
    currency: currencyCode.optional(),
    direction: z.enum(["debit", "credit"]).optional(),
    counterparty: z.string().trim().min(1).max(200).optional(),
    occurredDate: jakartaDateString.optional(),
    occurredTime: clockTime.optional(),
    occurredAt: z.number().int().min(0).max(8.64e15).optional(),
    suggestedGroupId: groupId.nullable().optional(),
    paymentMethod: z.string().trim().min(1).max(80).nullable().optional(),
    notes: z.string().trim().min(1).max(240).nullable().optional(),
    reference: z.string().trim().min(1).max(160).nullable().optional(),
  })
  .refine(
    (value) => Object.keys(value).some((key) => key !== "id"),
    "Provide at least one field to update.",
  );
export type DraftUpdateInput = z.infer<typeof draftUpdateInput>;

export const commitDraftInput = z.strictObject({
  id: z.string().uuid(),
  allowDuplicate: z.boolean().default(false),
  confirmDate: z.boolean().default(false),
  groupId: groupId.nullable().optional(),
});

export const rejectDraftInput = z.strictObject({
  id: z.string().uuid(),
});

// Migrated rows keep ids that are not UUIDs, so accept any bounded string.
export const deleteTransactionInput = z.strictObject({
  id: z.string().min(1).max(200),
});

export type DuplicateCandidate = {
  transactionId: string;
  counterparty: string;
  amountMinor: number;
  currency: string;
  occurredAt: number;
  localDate: string;
  reason: "same_day_payee_amount" | "same_day_amount";
};

export type DraftView = {
  id: string;
  kind: z.infer<typeof sourceKind>;
  status: DraftStatus;
  transactionId: string | null;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  payeeKey: string;
  amountMinor: number;
  currency: string;
  direction: "debit" | "credit";
  counterparty: string;
  occurredDate: string;
  occurredTime: string | null;
  occurredAt: number;
  suggestedGroupId: z.infer<typeof groupId> | null;
  suggestionSource: z.infer<typeof suggestionSource> | null;
  paymentMethod: string | null;
  notes: string | null;
  confidence: number | null;
  hasMedia: boolean;
};

/**
 * One Indonesian line the assistant forwards as is: "Guardian · Rp 197.000 · Perawatan diri ·
 * 16 Des 2026, 19.30". Ready-made text keeps tool vocabulary out of the reply.
 */
export function draftLine(
  draft: Pick<DraftView, "counterparty" | "amountMinor" | "currency" | "direction" | "occurredAt">,
  group: z.infer<typeof groupId> | null,
): string {
  const amount = formatCurrency(draft.amountMinor, draft.currency);
  const clock = new Date(draft.occurredAt + 7 * 3_600_000).toISOString().slice(11, 16);
  return [
    draft.counterparty,
    draft.direction === "credit" ? `+${amount}` : amount,
    group ? groupLabels[group] : ungroupedLabel,
    `${formatDay(jakartaDate(draft.occurredAt))}, ${clock.replace(":", ".")}`,
  ].join(" · ");
}

export type DateWarning = {
  occurredDate: string;
  today: string;
  daysFromToday: number;
  message: string;
};

/** "08:49" from "8:49" or "08:49:12". Anything else is null. */
export function parseClockTime(raw: string | null | undefined): string | null {
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(raw?.trim() ?? "");
  if (!match) return null;
  const [hour, minute] = [Number(match[1]), Number(match[2])];
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${match[2]}`;
}

/**
 * When a draft happened. A stated time wins. With none, today's draft takes the moment the
 * request arrived and any other day takes noon. Pass receivedAt null for rows that are
 * never "now", such as a CSV import.
 */
export function resolveOccurredAt(input: {
  date: string;
  time?: string | null;
  receivedAt: number | null;
}): number {
  validateToday(input.date);
  const time = parseClockTime(input.time);
  if (time) return Date.parse(`${input.date}T${time}:00+07:00`);
  if (input.receivedAt !== null && jakartaDate(input.receivedAt) === input.date)
    return input.receivedAt;
  return Date.parse(`${input.date}T12:00:00+07:00`);
}

const OLD_DATE_DAYS = 7;

/** Flags a draft dated more than a week back or after today, in Jakarta days. */
export function dateWarning(occurredAt: number, now: number): DateWarning | null {
  const occurredDate = jakartaDate(occurredAt);
  const today = jakartaDate(now);
  const daysFromToday = Math.round(
    (Date.parse(`${occurredDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000,
  );
  if (daysFromToday >= -OLD_DATE_DAYS && daysFromToday <= 0) return null;
  return {
    occurredDate,
    today,
    daysFromToday,
    message: `⚠️ Tanggal transaksi ini ${formatDateRange(occurredDate, occurredDate)}, bukan hari ini (${formatDateRange(today, today)}). Simpan di tanggal itu, atau pakai tanggal hari ini?`,
  };
}

function significantWords(name: string): Set<string> {
  return new Set((payeeKey(name).match(/[\p{L}]+/gu) ?? []).filter((word) => word.length >= 4));
}

export function findSoftDuplicates(
  candidate: {
    amountMinor: number;
    currency: string;
    direction: "debit" | "credit";
    counterparty: string;
    occurredDate: string;
    occurredAt: number;
  },
  existing: readonly {
    id: string;
    amountMinor: number;
    currency: string;
    direction: "debit" | "credit";
    counterparty: string;
    payeeKey: string;
    occurredAt: number;
  }[],
): DuplicateCandidate[] {
  const candidateKey = payeeKey(candidate.counterparty);
  const candidateWords = significantWords(candidate.counterparty);
  const matches: DuplicateCandidate[] = [];
  for (const row of existing) {
    if (
      row.amountMinor !== candidate.amountMinor ||
      row.currency !== candidate.currency ||
      row.direction !== candidate.direction
    )
      continue;
    const localDate = jakartaDate(row.occurredAt);
    const sameDay = localDate === candidate.occurredDate;
    const withinWindow = Math.abs(row.occurredAt - candidate.occurredAt) <= 12 * 3_600_000;
    if (!sameDay && !withinWindow) continue;
    const samePayee =
      row.payeeKey === candidateKey ||
      [...significantWords(row.counterparty)].some((word) => candidateWords.has(word));
    matches.push({
      transactionId: row.id,
      counterparty: row.counterparty,
      amountMinor: row.amountMinor,
      currency: row.currency,
      occurredAt: row.occurredAt,
      localDate,
      reason: samePayee ? "same_day_payee_amount" : "same_day_amount",
    });
  }
  return matches.sort((a, b) => {
    if (a.reason !== b.reason) return a.reason === "same_day_payee_amount" ? -1 : 1;
    return (
      Math.abs(a.occurredAt - candidate.occurredAt) - Math.abs(b.occurredAt - candidate.occurredAt)
    );
  });
}

const mediaMimeMap = new Map<string, { mimeType: string; kind: "voice" | "receipt_image" }>([
  ["audio/ogg", { mimeType: "audio/ogg", kind: "voice" }],
  ["audio/opus", { mimeType: "audio/ogg", kind: "voice" }],
  ["audio/mpeg", { mimeType: "audio/mpeg", kind: "voice" }],
  ["audio/mp3", { mimeType: "audio/mpeg", kind: "voice" }],
  ["audio/mp4", { mimeType: "audio/mp4", kind: "voice" }],
  ["audio/m4a", { mimeType: "audio/mp4", kind: "voice" }],
  ["audio/x-m4a", { mimeType: "audio/mp4", kind: "voice" }],
  ["audio/wav", { mimeType: "audio/wav", kind: "voice" }],
  ["audio/x-wav", { mimeType: "audio/wav", kind: "voice" }],
  ["audio/webm", { mimeType: "audio/webm", kind: "voice" }],
  ["image/jpeg", { mimeType: "image/jpeg", kind: "receipt_image" }],
  ["image/jpg", { mimeType: "image/jpeg", kind: "receipt_image" }],
  ["image/png", { mimeType: "image/png", kind: "receipt_image" }],
  ["image/webp", { mimeType: "image/webp", kind: "receipt_image" }],
  ["application/pdf", { mimeType: "application/pdf", kind: "receipt_image" }],
]);

const MAX_MEDIA_BYTES = 10 * 1024 * 1024;

export function mediaSpec(
  contentType: string | null,
): { mimeType: string; kind: "voice" | "receipt_image"; maxBytes: number } | null {
  if (!contentType) return null;
  const base = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const entry = mediaMimeMap.get(base);
  if (!entry) return null;
  return { ...entry, maxBytes: MAX_MEDIA_BYTES };
}

export type CsvColumnMapping = {
  dateCol: number;
  timeCol: number | null;
  counterpartyCol: number;
  amountCol: number | null;
  debitCol: number | null;
  creditCol: number | null;
  directionCol: number | null;
  currencyCol: number | null;
  referenceCol: number | null;
};

export type CsvParsedRow = {
  rowNumber: number;
  amountMinor: number;
  currency: string;
  direction: "debit" | "credit";
  counterparty: string;
  occurredDate: string;
  occurredTime: string | null;
  occurredAt: number;
  reference: string | null;
};

function parseCsvRows(text: string): string[][] {
  const input = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((value) => value.trim().length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((value) => value.trim().length > 0)) rows.push(row);
  return rows;
}

function findHeader(headers: readonly string[], patterns: readonly RegExp[]): number | null {
  for (const pattern of patterns) {
    const index = headers.findIndex((header) => pattern.test(header));
    if (index !== -1) return index;
  }
  return null;
}

function detectCsvMapping(headers: readonly string[]): CsvColumnMapping | null {
  const normalized = headers.map((header) => header.trim().toLowerCase());
  const dateCol = findHeader(normalized, [/^date$/, /tanggal/, /\btgl\b/, /date/]);
  const counterpartyCol = findHeader(normalized, [
    /counterparty/,
    /merchant/,
    /payee/,
    /keterangan/,
    /uraian/,
    /description/,
    /desc/,
    /note/,
  ]);
  const debitCol = findHeader(normalized, [/^debit$/, /^debet$/, /keluar/, /expense/, /outflow/]);
  const creditCol = findHeader(normalized, [/^credit$/, /^kredit$/, /masuk/, /income/, /inflow/]);
  const amountCol = findHeader(normalized, [/^amount$/, /nominal/, /jumlah/, /total/, /value/]);
  if (dateCol === null || counterpartyCol === null) return null;
  if (amountCol === null && debitCol === null && creditCol === null) return null;
  const timeCol = findHeader(normalized, [
    /^time$/,
    /^waktu$/,
    /^jam$/,
    /time/,
    /waktu/,
    /\bjam\b/,
  ]);
  return {
    dateCol,
    // "Date/Time" is one column: its time rides in the date cell.
    timeCol: timeCol === dateCol ? null : timeCol,
    counterpartyCol,
    amountCol,
    debitCol,
    creditCol,
    directionCol: findHeader(normalized, [/direction/, /^type$/, /jenis/, /cr\/db/, /dc/]),
    currencyCol: findHeader(normalized, [/currency/, /mata\s*uang/, /^ccy$/]),
    referenceCol: findHeader(normalized, [/reference/, /^ref$/, /transaction\s*id/, /^id$/]),
  };
}

function parseFlexibleAmountMinor(raw: string): { signedMinor: number } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const negative = trimmed.startsWith("-") || (trimmed.startsWith("(") && trimmed.endsWith(")"));
  const cleaned = trimmed.replaceAll(/^(?:rp\.?|idr|usd|sgd)\s*/gi, "").replaceAll(/[^\d.,]/g, "");
  if (!cleaned) return null;
  let normalized: string;
  const lastDot = cleaned.lastIndexOf(".");
  const lastComma = cleaned.lastIndexOf(",");
  if (lastDot !== -1 && lastComma !== -1) {
    if (lastComma > lastDot) {
      normalized = cleaned.replaceAll(".", "").replace(",", ".");
    } else {
      normalized = cleaned.replaceAll(",", "");
    }
  } else if (lastComma !== -1) {
    const decimals = cleaned.length - lastComma - 1;
    normalized = decimals === 2 ? cleaned.replace(",", ".") : cleaned.replaceAll(",", "");
  } else if (lastDot !== -1) {
    const decimals = cleaned.length - lastDot - 1;
    const dotCount = (cleaned.match(/\./g) ?? []).length;
    normalized = dotCount === 1 && decimals === 2 ? cleaned : cleaned.replaceAll(".", "");
  } else {
    normalized = cleaned;
  }
  const value = Number(normalized);
  if (!Number.isFinite(value) || value <= 0) return null;
  const minor = Math.round(value * 100);
  if (!Number.isSafeInteger(minor) || minor <= 0) return null;
  return { signedMinor: negative ? -minor : minor };
}

function parseFlexibleDate(raw: string): string | null {
  const trimmed = raw.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (iso) {
    const candidate = `${iso[1]}-${iso[2]}-${iso[3]}`;
    try {
      validateToday(candidate);
      return candidate;
    } catch {
      return null;
    }
  }
  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/.exec(trimmed);
  if (dmy) {
    const candidate = `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
    try {
      validateToday(candidate);
      return candidate;
    } catch {
      return null;
    }
  }
  return null;
}

export function parseCsvImport(
  csvText: string,
  options: { defaultCurrency?: string; maxRows?: number; mapping?: CsvColumnMapping } = {},
): {
  headers: string[];
  mapping: CsvColumnMapping | null;
  rows: CsvParsedRow[];
  skipped: { rowNumber: number; reason: string }[];
} {
  const matrix = parseCsvRows(csvText);
  if (matrix.length < 2) return { headers: matrix[0] ?? [], mapping: null, rows: [], skipped: [] };
  const headers = matrix[0].map((cell) => cell.trim());
  const mapping = options.mapping ?? detectCsvMapping(headers);
  if (!mapping) return { headers, mapping: null, rows: [], skipped: [] };
  const maxRows = options.maxRows ?? 50;
  const defaultCurrency = (options.defaultCurrency ?? "IDR").toUpperCase();
  const rows: CsvParsedRow[] = [];
  const skipped: { rowNumber: number; reason: string }[] = [];
  for (let i = 1; i < matrix.length && rows.length < maxRows; i++) {
    const cells = matrix[i];
    const rowNumber = i + 1;
    const occurredDate = parseFlexibleDate(cells[mapping.dateCol] ?? "");
    const counterparty = (cells[mapping.counterpartyCol] ?? "").trim().replaceAll(/\s+/g, " ");
    if (!occurredDate) {
      skipped.push({ rowNumber, reason: "Unrecognized date." });
      continue;
    }
    if (!counterparty) {
      skipped.push({ rowNumber, reason: "Missing counterparty." });
      continue;
    }
    let amountMinor: number | null = null;
    let direction: "debit" | "credit" = "debit";
    const debitParsed =
      mapping.debitCol !== null ? parseFlexibleAmountMinor(cells[mapping.debitCol] ?? "") : null;
    const creditParsed =
      mapping.creditCol !== null ? parseFlexibleAmountMinor(cells[mapping.creditCol] ?? "") : null;
    if (debitParsed && !creditParsed) {
      amountMinor = Math.abs(debitParsed.signedMinor);
      direction = "debit";
    } else if (creditParsed && !debitParsed) {
      amountMinor = Math.abs(creditParsed.signedMinor);
      direction = "credit";
    } else if (mapping.amountCol !== null) {
      const parsed = parseFlexibleAmountMinor(cells[mapping.amountCol] ?? "");
      if (parsed) {
        amountMinor = Math.abs(parsed.signedMinor);
        direction = "debit";
        if (mapping.directionCol !== null) {
          const dirRaw = (cells[mapping.directionCol] ?? "").trim().toLowerCase();
          if (/^(cr|credit|masuk|in|income|\+)$/.test(dirRaw)) direction = "credit";
          else if (/^(db|dr|debit|keluar|out|expense|-)$/.test(dirRaw)) direction = "debit";
        } else if ((cells[mapping.amountCol] ?? "").trim().startsWith("+")) {
          direction = "credit";
        }
      }
    }
    if (amountMinor === null) {
      skipped.push({ rowNumber, reason: "Missing or invalid amount." });
      continue;
    }
    const rawCurrency =
      mapping.currencyCol !== null ? (cells[mapping.currencyCol] ?? "").trim().toUpperCase() : "";
    const currency = /^[A-Z]{3}$/.test(rawCurrency) ? rawCurrency : defaultCurrency;
    const occurredTime =
      parseClockTime(mapping.timeCol !== null ? cells[mapping.timeCol] : null) ??
      parseClockTime(/[T\s](\d{1,2}:\d{2}(?::\d{2})?)/.exec(cells[mapping.dateCol] ?? "")?.[1]);
    const rawRef = mapping.referenceCol !== null ? (cells[mapping.referenceCol] ?? "").trim() : "";
    rows.push({
      rowNumber,
      amountMinor,
      currency,
      direction,
      counterparty: counterparty.slice(0, 200),
      occurredDate,
      occurredTime,
      occurredAt: resolveOccurredAt({ date: occurredDate, time: occurredTime, receivedAt: null }),
      reference: rawRef ? `import:${rawRef.slice(0, 140)}` : null,
    });
  }
  return { headers, mapping, rows, skipped };
}
