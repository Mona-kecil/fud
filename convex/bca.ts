import type { Parser } from "./parsers";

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

function cellText(html: string): string {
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
  const fields = new Map<string, string>();
  // The outer layout table wraps the receipt, so only read rows without nested rows.
  for (const row of html.matchAll(/<tr\b[^>]*>((?:(?!<tr\b)[\s\S])*?)<\/tr\s*>/gi)) {
    const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td\s*>/gi)].map((cell) =>
      cellText(cell[1]),
    );
    if (cells.length === 3 && cells[1] === ":") fields.set(cells[0], cells[2]);
  }
  return fields;
}

function required(fields: Map<string, string>, label: string): string {
  const value = fields.get(label);
  if (!value) throw new Error(`Missing ${label}`);
  return value;
}

function transactionDate(value: string): number {
  const parts = /^(\d{2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(value);
  if (!parts) throw new Error("Invalid Transaction Date");
  const [, dayText, monthText, yearText, hourText, minuteText, secondText] = parts;
  const month = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ").indexOf(monthText);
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
    throw new Error("Invalid Transaction Date");
  }
  // BCA dates use Jakarta time (UTC+7), with no daylight saving.
  return date.getTime() - 7 * 60 * 60 * 1000;
}

function totalPayment(value: string): { currency: string; amountMinor: number } {
  const parts = /^([A-Z]{3}) (\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})$/.exec(value);
  if (!parts) throw new Error("Invalid Total Payment");
  const amountMinor = Number(parts[2].replace(/,/g, "")) * 100 + Number(parts[3]);
  if (!Number.isSafeInteger(amountMinor)) throw new Error("Invalid Total Payment");
  return { currency: parts[1], amountMinor };
}

export const bcaParser: Parser = {
  id: "bca-internet-transaction-journal",
  matchesSender: (sender) =>
    /^(?:bca@bca\.co\.id|[^<>]*<\s*bca@bca\.co\.id\s*>)$/i.test(sender.trim()),
  parse: (email) => {
    if (email.subject !== "Internet Transaction Journal") return null;
    if (!email.html) throw new Error("Missing HTML");
    const fields = fieldsFromHtml(email.html);
    if (required(fields, "Status") !== "Successful") return null;
    const counterparty = fields.get("Payment to") || fields.get("Company/Product Name");
    if (!counterparty) throw new Error("Missing counterparty");
    const { amountMinor, currency } = totalPayment(required(fields, "Total Payment"));
    return {
      amountMinor,
      currency,
      direction: "debit",
      counterparty,
      occurredAt: transactionDate(required(fields, "Transaction Date")),
    };
  },
};
