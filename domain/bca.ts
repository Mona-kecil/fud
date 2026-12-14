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

function field(fields: Map<string, string>, ...labels: string[]): string | undefined {
  for (const label of labels) {
    if (fields.has(label)) return label;
  }
}

function required(fields: Map<string, string>, ...labels: string[]): string {
  const label = field(fields, ...labels);
  const value = label && fields.get(label);
  if (!value) throw new Error(`Missing ${labels[0]}`);
  return value;
}

const months: Record<string, number> = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Mei: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Agu: 7,
  Sep: 8,
  Oct: 9,
  Okt: 9,
  Nov: 10,
  Dec: 11,
  Des: 11,
  Januari: 0,
  Februari: 1,
  Maret: 2,
  April: 3,
  Juni: 5,
  Juli: 6,
  Agustus: 7,
  September: 8,
  Oktober: 9,
  November: 10,
  Desember: 11,
};

function transactionDate(value: string): number {
  const parts = /^(\d{2}) ([A-Z][a-z]+) (\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(value);
  if (!parts) throw new Error("Invalid Transaction Date");
  const [, dayText, monthText, yearText, hourText, minuteText, secondText] = parts;
  const month = months[monthText];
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
    month === undefined ||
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

function money(value: string, label: string): { currency: string; amountMinor: number } {
  const parts = /^([A-Z]{3}) (\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})$/.exec(value);
  if (!parts) throw new Error(`Invalid ${label}`);
  const amountMinor = Number(parts[2].replace(/,/g, "")) * 100 + Number(parts[3]);
  if (!Number.isSafeInteger(amountMinor)) throw new Error(`Invalid ${label}`);
  return { currency: parts[1], amountMinor };
}

function accountAmount(fields: Map<string, string>) {
  const total = field(fields, "Total Payment", "Total Bayar", "Total Transfer");
  const label =
    total ||
    field(
      fields,
      "Initial Deposit",
      "Top Up Amount",
      "Nominal Top Up",
      "Source Amount",
      "Nominal Asal",
      "Transfer Amount",
      "Target Amount",
      "Nominal Tujuan",
      "Amount",
      "Nominal",
    );
  if (!label) throw new Error("Missing Total Payment");
  const amount = money(required(fields, label), label);
  const sourceCurrency = field(fields, "Source Currency", "Mata Uang Asal");
  if (sourceCurrency) {
    const parts = /^([A-Z]{3})(?: - .+)?$/.exec(required(fields, sourceCurrency));
    if (!parts) throw new Error("Invalid Source Currency");
    if (parts[1] !== amount.currency) throw new Error("Missing account-side amount");
  }
  const feeLabel = field(fields, "Fee", "Biaya", "Admin Fee", "Biaya Admin");
  if (feeLabel) {
    const fee = money(required(fields, feeLabel), feeLabel);
    if (fee.currency !== amount.currency) throw new Error("Fee currency differs from account");
    // A stated total already includes the fee; other receipts show the two parts.
    if (!total) amount.amountMinor += fee.amountMinor;
  }
  if (!Number.isSafeInteger(amount.amountMinor)) throw new Error("Invalid account amount");
  return amount;
}

export const bcaSubjects = [
  "Internet Transaction Journal",
  "Tarik Tunai Berhasil",
  "Cash Withdrawal Successful",
  "Setor Tunai Berhasil",
  "Cash Deposit Successful",
] as const;

function matchesSender(sender: string): boolean {
  return /^(?:bca@bca\.co\.id|[^<>]*<\s*bca@bca\.co\.id\s*>)$/i.test(sender.trim());
}

function receiptFields(html: string | undefined): Map<string, string> {
  if (!html) throw new Error("Missing HTML");
  return fieldsFromHtml(html);
}

function successful(fields: Map<string, string>): boolean {
  return ["Successful", "Berhasil", "Pocket Creation Successful"].includes(
    required(fields, "Status"),
  );
}

function occurredAt(fields: Map<string, string>): number {
  return transactionDate(required(fields, "Transaction Date", "Tanggal Transaksi"));
}

export const bcaParser: Parser = {
  id: "bca-internet-transaction-journal",
  matchesSender,
  parse: (email) => {
    if (email.subject !== bcaSubjects[0]) return null;
    const fields = receiptFields(email.html);
    // Beneficiary removal journals share the subject but describe no money movement.
    if (
      !fields.has("Status") &&
      cellText(email.html!).includes("You have just removed a beneficiary account through myBCA.")
    ) {
      return null;
    }
    if (!successful(fields)) return null;
    const { amountMinor, currency } = accountAmount(fields);
    if (amountMinor === 0) return null;
    const counterparty =
      fields.get("Payment to") ||
      fields.get("Pembayaran Ke") ||
      fields.get("Company/Product Name") ||
      fields.get("Nama Perusahaan/Produk") ||
      fields.get("Beneficiary Name") ||
      fields.get("Nama Penerima") ||
      fields.get("Pocket Name") ||
      (field(fields, "Top Up Amount", "Nominal Top Up") ? "Flazz" : undefined);
    if (!counterparty) throw new Error("Missing counterparty");
    const bankTransfer =
      (counterparty === fields.get("Beneficiary Name") ||
        counterparty === fields.get("Nama Penerima")) &&
      (fields.get("Transfer Type") === "Transfer to other bank" ||
        fields.get("Jenis Transfer") === "Transfer ke bank lain" ||
        fields.get("Type of Transaction") === "QRIS Transfer");
    return {
      ...(bankTransfer ? { bankTransfer: true as const } : {}),
      amountMinor,
      currency,
      direction: "debit",
      counterparty,
      occurredAt: occurredAt(fields),
    };
  },
};

const cashDirections = new Map<string, "debit" | "credit">([
  [bcaSubjects[1], "debit"],
  [bcaSubjects[2], "debit"],
  [bcaSubjects[3], "credit"],
  [bcaSubjects[4], "credit"],
]);

export const bcaCashParser: Parser = {
  id: "bca-cash",
  matchesSender,
  parse: (email) => {
    const direction = cashDirections.get(email.subject);
    if (!direction) return null;
    const fields = receiptFields(email.html);
    if (!successful(fields)) return null;
    const { amountMinor, currency } = accountAmount(fields);
    if (amountMinor === 0) return null;
    const counterparty =
      direction === "credit"
        ? required(fields, "Beneficiary Name", "Nama Penerima")
        : "Cash withdrawal";
    return {
      amountMinor,
      currency,
      direction,
      ...(direction === "credit" ? { incoming: true as const } : {}),
      counterparty,
      occurredAt: occurredAt(fields),
    };
  },
};
