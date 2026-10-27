import { slimHtml } from "./emailBody";
import type { EmailPayload } from "./emailPayload";
import type { ParsedTransaction, Parser } from "./parsers";

export const appleSubjects = ["Fwd: Your receipt from Apple.", "Fwd: Your invoice from Apple."];
const sections = ["App Store", "Apple Services", "iCloud+"];
const months = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  rsquo: "’",
  lsquo: "‘",
  ndash: "–",
  mdash: "—",
};

function decodeEntities(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (!name.startsWith("#")) return entities[name.toLowerCase()] ?? entity;
    const hex = name[1].toLowerCase() === "x";
    const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code)
      : entity;
  });
}

function bodyLines(email: Readonly<EmailPayload>): string[] {
  const text =
    email.html === undefined
      ? (email.text ?? "").replace(/<https?:\/\/[^>]*>/g, "")
      : decodeEntities(
          slimHtml(email.html)
            .replace(/<\/?(?:p|div|br|td|tr|h[1-6]|table|blockquote)\b[^>]*>/gi, "\n")
            .replace(/<[^>]*>/g, ""),
        );
  return text
    .replace(/\b(Order ID:|Document:|Apple Account:)(?=\S)/g, "$1\n")
    .split(/[\n\t]/)
    .map((line) =>
      line
        .replace(/^\s*(?:>\s*)+/, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean);
}

function forwardedDate(value: string | undefined): number {
  if (!value) throw new Error("Missing forwarded Date");
  const parts =
    /^(\d{1,2}) ([A-Za-z]+) (\d{4}) at (\d{2})[.:](\d{2})[.:](\d{2}) GMT([+-])(\d{1,2})(?::(\d{2}))?$/.exec(
      value,
    );
  if (!parts) throw new Error("Invalid forwarded Date");
  const [
    ,
    dayText,
    monthText,
    yearText,
    hourText,
    minuteText,
    secondText,
    sign,
    offsetText,
    offsetMinuteText,
  ] = parts;
  const month = months.indexOf(monthText);
  const [day, year, hour, minute, second, offset, offsetMinute] = [
    dayText,
    yearText,
    hourText,
    minuteText,
    secondText,
    offsetText,
    offsetMinuteText ?? "0",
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
    date.getUTCSeconds() !== second ||
    offset > 14 ||
    offsetMinute > 59 ||
    (offset === 14 && offsetMinute !== 0)
  ) {
    throw new Error("Invalid forwarded Date");
  }
  return date.getTime() - (sign === "+" ? 1 : -1) * (offset * 60 + offsetMinute) * 60_000;
}

function money(value: string | undefined): number {
  if (!value) throw new Error("Missing Apple amount");
  if (!value.startsWith("Rp ")) throw new Error("Unsupported Apple currency");
  const parts = /^Rp (\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{2}))?$/.exec(value);
  if (!parts) throw new Error("Invalid Apple amount");
  const amount = Number(parts[1].replace(/\./g, "")) * 100 + Number(parts[2] ?? 0);
  if (!Number.isSafeInteger(amount)) throw new Error("Invalid Apple amount");
  return amount;
}

function orderId(lines: string[], label: string): string {
  const index = lines.indexOf(label);
  const value = index === -1 ? undefined : lines[index + 1];
  if (!value || !/^[A-Z0-9]+$/.test(value)) throw new Error("Missing or invalid Apple Order ID");
  return value;
}

function item(lines: string[]): { counterparty: string; price: number } {
  const prices = lines.filter(
    (line, index) =>
      /^(?:Rp|[A-Z]{3}|[$€£¥])\s*[-\d]/.test(line) &&
      !lines[index - 1]?.startsWith("Inclusive of VAT at"),
  );
  if (prices.length > 1 || lines.some((line) => sections.includes(line))) {
    throw new Error("Apple order has more than one item");
  }
  const counterparty = lines[0];
  if (!counterparty || prices[0] === counterparty) throw new Error("Missing Apple item title");
  return { counterparty, price: money(prices[0]) };
}

function receipt(lines: string[]): {
  amountMinor: number;
  counterparty: string;
  reference: string;
} {
  const billing = lines.indexOf("Billing and Payment");
  let reference: string;
  let purchase: ReturnType<typeof item>;
  let amountMinor: number;
  if (billing !== -1) {
    reference = `apple:${orderId(lines, "Order ID:")}`;
    const account = lines.indexOf("Apple Account:");
    if (account === -1 || account + 2 >= billing) throw new Error("Missing Apple item");
    purchase = item(lines.slice(account + 2, billing));
    const card = lines.findIndex(
      (line, index) => index > billing && /(?:••••|\.{4}) \d{4}$/.test(line),
    );
    if (card === -1) throw new Error("Missing Apple card line");
    amountMinor = money(lines[card + 1]);
  } else {
    reference = `apple:${orderId(lines, "ORDER ID")}`;
    const section = lines.findIndex((line) => sections.includes(line));
    const total = lines.indexOf("TOTAL");
    if (section === -1 || total <= section) throw new Error("Missing Apple item or TOTAL");
    const subtotal = lines.indexOf("Subtotal", section);
    purchase = item(lines.slice(section + 1, subtotal === -1 ? total : subtotal));
    amountMinor = money(lines[total + 1]);
  }
  if (amountMinor !== purchase.price) throw new Error("Apple item price differs from total");
  return { amountMinor, counterparty: purchase.counterparty, reference };
}

export const appleParser: Parser = {
  id: "apple-receipt",
  matchesSender: () => true,
  parse: (email) => {
    if (!appleSubjects.includes(email.subject)) return null;
    const lines = bodyLines(email);
    const start = lines.indexOf("Begin forwarded message:");
    if (start === -1) return null;
    const firstReceipt = lines.findIndex(
      (line, index) => index > start && /^(?:Receipt|Invoice)$/.test(line),
    );
    const headers = lines.slice(start + 1, firstReceipt === -1 ? undefined : firstReceipt);
    const from = headers.find((line) => line.startsWith("From: "))?.slice(6);
    if (
      !from ||
      !/^(?:[^\s<>@]+@email\.apple\.com|[^<>]*<[^\s<>@]+@email\.apple\.com>)$/i.test(from)
    )
      return null;
    const occurredAt = forwardedDate(headers.find((line) => line.startsWith("Date: "))?.slice(6));
    if (firstReceipt === -1) throw new Error("Missing Apple receipt");
    const copies: ReturnType<typeof receipt>[] = [];
    let copyStart = firstReceipt;
    for (let i = firstReceipt + 1; i <= lines.length; i++) {
      if (i !== lines.length && !/^(?:Receipt|Invoice)$/.test(lines[i])) continue;
      copies.push(receipt(lines.slice(copyStart, i)));
      copyStart = i;
    }
    // Apple's desktop and mobile receipts survive slimming; validate both copies.
    const charge = copies[0];
    if (copies.some((copy) => JSON.stringify(copy) !== JSON.stringify(charge))) {
      throw new Error("Apple receipt copies differ");
    }
    if (charge.amountMinor === 0) return null;
    return {
      ...charge,
      currency: "IDR",
      direction: "debit",
      occurredAt,
    } satisfies ParsedTransaction;
  },
};
