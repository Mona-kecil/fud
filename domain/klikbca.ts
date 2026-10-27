import type { Parser } from "./parsers";

export const klikbcaSubjects = [
  "Informasi Transaksi Online - Debit BCA [BERHASIL]",
  "Informasi Pengembalian Dana Transaksi Debit BCA",
] as const;
const [purchaseSubject, refundSubject] = klikbcaSubjects;

const entities: Record<string, string> = {
  amp: "&",
  apos: "'",
  quot: '"',
  lt: "<",
  gt: ">",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
};

function paragraphText(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
      if (!name.startsWith("#")) return entities[name] ?? entity;
      const hex = name[1].toLowerCase() === "x";
      const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : entity;
    })
    .replace(/\s+/g, " ")
    .trim();
}

function fieldsFromHtml(html: string): Map<string, string> {
  const paragraphs = [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/gi)].map((p) =>
    paragraphText(p[1]),
  );
  const fields = new Map<string, string>();
  // Each label and value has its own paragraph inside separate nested tables.
  for (let i = 1; i < paragraphs.length; i++) {
    if (!paragraphs[i].startsWith(":")) continue;
    const label = paragraphs[i - 1];
    if (fields.has(label)) throw new Error("Duplicate transaction field");
    fields.set(label, paragraphs[i].slice(1).trim());
  }
  return fields;
}

function required(fields: Map<string, string>, label: string): string {
  const value = fields.get(label);
  if (!value) throw new Error(`Missing ${label}`);
  return value;
}

function money(value: string, label: string): { amountMinor: number; currency: string } {
  // BCA printed a literal CURRENCY_CODE in March 2026; those amounts are rupiah.
  const parts = /^([A-Z]{3}|CURRENCY_CODE) (\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{2}))?$/.exec(value);
  if (!parts) throw new Error(`Invalid ${label}`);
  const amountMinor = Number(parts[2].replace(/\./g, "")) * 100 + Number(parts[3] ?? 0);
  if (!Number.isSafeInteger(amountMinor)) throw new Error(`Invalid ${label}`);
  return { amountMinor, currency: parts[1] === "CURRENCY_CODE" ? "IDR" : parts[1] };
}

const months = [
  ["januari", "jan"],
  ["februari", "feb"],
  ["maret", "mar"],
  ["april", "apr"],
  ["mei"],
  ["juni", "jun"],
  ["juli", "jul"],
  ["agustus", "agu", "ags", "agt"],
  ["september", "sep"],
  ["oktober", "okt"],
  ["november", "nov"],
  ["desember", "des"],
];

function transactionDate(value: string): number {
  const parts = /^(\d{1,2})[- ](\d{1,2}|[a-z]+)[- ](\d{4}) (\d{2}):(\d{2}):(\d{2}) WIB$/i.exec(
    value,
  );
  if (!parts) throw new Error("Invalid Waktu");
  const [, dayText, monthText, yearText, hourText, minuteText, secondText] = parts;
  const month = /^\d+$/.test(monthText)
    ? Number(monthText) - 1
    : months.findIndex((names) => names.includes(monthText.toLowerCase()));
  const [day, year, hour, minute, second] = [
    dayText,
    yearText,
    hourText,
    minuteText,
    secondText,
  ].map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  date.setUTCHours(hour, minute, second, 0);
  if (
    month < 0 ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second
  ) {
    throw new Error("Invalid Waktu");
  }
  // WIB is UTC+7 and has no daylight saving.
  const occurredAt = date.getTime() - 7 * 60 * 60 * 1000;
  if (!Number.isSafeInteger(occurredAt) || occurredAt < 0) throw new Error("Invalid Waktu");
  return occurredAt;
}

export const klikbcaParser: Parser = {
  id: "klikbca-debit-card",
  matchesSender: (sender) =>
    /^(?:pasporbca@klikbca\.com|[^<>]*<\s*pasporbca@klikbca\.com\s*>)$/i.test(sender.trim()),
  parse: (email) => {
    if (email.subject !== purchaseSubject && email.subject !== refundSubject) return null;
    if (!email.html) throw new Error("Missing HTML");
    const refund = email.subject === refundSubject;
    const body = paragraphText(email.html);
    const announcement = body.split("Nomor Kartu", 1)[0];
    // Refund notices describe the failed purchase, then confirm the returned funds.
    if (refund) {
      if (!/dana Anda telah dikembalikan\s*:/i.test(announcement)) {
        throw new Error("Missing refund confirmation");
      }
    } else if (/\b(?:TIDAK\s+BERHASIL|GAGAL|FAILED)\b/i.test(announcement)) {
      return null;
    }
    const fields = fieldsFromHtml(email.html);
    const total = money(required(fields, "Nilai Transaksi"), "Nilai Transaksi");
    for (const label of ["Biaya", "Biaya Transaksi"]) {
      if (!fields.has(label)) continue;
      const fee = money(required(fields, label), label);
      if (fee.currency !== total.currency) throw new Error("Fee currency mismatch");
      total.amountMinor += fee.amountMinor;
      if (!Number.isSafeInteger(total.amountMinor)) throw new Error("Invalid transaction total");
    }
    if (total.amountMinor === 0) return null;
    return {
      amountMinor: total.amountMinor,
      currency: total.currency,
      direction: refund ? "credit" : "debit",
      counterparty: required(fields, "Merchant"),
      occurredAt: transactionDate(required(fields, "Waktu")),
    };
  },
};
