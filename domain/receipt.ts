import { slimHtml } from "./emailBody";
import type { EmailPayload } from "./emailPayload";
import type { ParsedTransaction } from "./parsers";

// Gmail discovery and the subject check must agree even when a provider adds an order number.
export const receiptTerms = [
  "receipt",
  "payment",
  "paid",
  "purchase",
  "transaction",
  "transfer",
  "refund",
  "invoice",
  "debited",
  "credited",
  "money received",
  "you sent",
  "you received",
  "refunded",
  "money sent",
  "charge",
  "charged",
  "dana diterima",
  "pembayaran diterima",
  "menerima dana",
  "menerima uang",
  "order confirmation",
  "top up",
  "struk",
  "transaksi",
  "pembayaran",
  "pembelian",
  "pengembalian dana",
  "dana masuk",
  "uang masuk",
  "kirim uang",
  "isi saldo",
  "bukti bayar",
  "pesanan",
  "lunas",
  "qris",
];
const candidate = new RegExp(`\\b(?:${receiptTerms.join("|")})\\b`, "i");
export const rejectedReceipt =
  /\b(?:not (?:yet )?(?:successful|completed|paid|processed|a receipt)|unsuccessful payment|payment required|scheduled payment|scheduled transfer|payment reminder|pembayaran terjadwal|transfer terjadwal|transaksi dibatalkan|tidak berhasil|tidak sukses|failed|unsuccessful|declined|rejected|cancelled|canceled|pending|unpaid|overdue|awaiting payment|payment due|reminder|verification code|otp|one[- ]time password|gagal|dibatalkan|ditolak|tertunda|belum (?:berhasil|lunas|dibayar)|menunggu pembayaran|jatuh tempo|kode verifikasi|pengingat)\b/i;
export function receiptSubject(subject: string) {
  return (
    subject.length <= 256 &&
    !/[\r\n]/.test(subject) &&
    candidate.test(subject) &&
    !rejectedReceipt.test(subject) &&
    !/^(?:re|fw|fwd|balas|teruskan)\s*:|\b(?:promo|promosi|diskon|discount|voucher|sale|newsletter|statement|monthly report|laporan bulanan|reward|cashback|request|requested|permintaan)\b/i.test(
      subject.trim(),
    )
  );
}

const entity: Record<string, string> = {
  amp: "&",
  nbsp: " ",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  ensp: " ",
  emsp: " ",
  euro: "€",
  pound: "£",
  rsquo: "’",
};
export function linesOf(body: string, html: boolean) {
  const text = html
    ? slimHtml(body)
        .replace(/<\/?(?:p|div|br|td|th|tr|li|h[1-6]|table|section)\b[^>]*>/gi, "\n")
        .replace(/<[^>]*>/g, "")
        .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, key: string) => {
          if (!key.startsWith("#")) return entity[key.toLowerCase()] ?? match;
          const hex = key[1].toLowerCase() === "x";
          const code = parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
          return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
        })
    : body;
  return text
    .split(/[\r\n\t]+/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => s && s !== ":");
}

export const currencyUnit =
  /Rp\.?|IDR|USD|US\$|EUR|€|GBP|£|SGD|S\$|MYR|RM|AUD|CAD|JPY|CNY|HKD|THB|PHP|INR|KRW|VND|CHF|NZD|TWD/i;
const currencies = new RegExp(`^(${currencyUnit.source})\\s*([\\d.,]+)$`, "i");
export function money(raw: string) {
  const normal = raw
    .trim()
    .replace(/,-$/, "")
    .replace(/^([\d.,]+)\s+([a-z]{3})$/i, "$2 $1");
  const match = currencies.exec(normal);
  if (!match || match[2].length > 24) return null;
  const [, unit, value] = match;
  const code = unit.toUpperCase();
  const aliases: Record<string, string> = {
    RP: "IDR",
    "RP.": "IDR",
    US$: "USD",
    S$: "SGD",
    RM: "MYR",
    "€": "EUR",
    "£": "GBP",
  };
  const currency = aliases[code] ?? code;
  // Reject malformed groupings instead of guessing which separator was the decimal.
  if (
    !/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(value) &&
    !/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(value)
  )
    return null;
  const fraction = /[.,](\d{1,2})$/.exec(value)?.[1] ?? "";
  const digits = value.replace(/[.,]/g, "");
  const amountMinor = Number(digits.padEnd(digits.length + 2 - fraction.length, "0"));
  return Number.isSafeInteger(amountMinor) && amountMinor > 0 ? { amountMinor, currency } : null;
}

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
export function timestamp(value: string, receivedAt: number) {
  const normalized = value
    .replace(/^([a-z]+) (\d{1,2}),? (\d{4})/i, "$2 $1 $3")
    .replace(/ (?:at|pukul) /i, " ");
  const match =
    /^(?:(\d{4})-(\d\d)-(\d\d)|(\d{1,2})[ /.-]([a-z]+|\d{1,2})[ /.-](\d{4}))(?:[, T]+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?)?\s*(WIB|WITA|WIT|Z|UTC|[+-]\d\d:?\d\d)?$/i.exec(
      normalized,
    );
  if (!match) return null;
  const [
    ,
    isoYear,
    isoMonth,
    isoDay,
    dayText,
    monthText,
    yearText,
    h = "00",
    m = "00",
    s = "00",
    zone,
  ] = match;
  const year = Number(isoYear ?? yearText),
    day = Number(isoDay ?? dayText);
  const rawMonth = (isoMonth ?? monthText).toLowerCase();
  if (
    !/^([0-9]{1,2}|jan(uary|uari)?|feb(ruary|ruari)?|mar(ch|et)?|apr(il)?|may|mei|jun(e|i)?|jul(y|i)?|aug(ust)?|agu(stus)?|sep(tember)?|oct(ober)?|okt(ober)?|nov(ember)?|dec(ember)?|des(ember)?)$/.test(
      rawMonth,
    )
  )
    return null;
  const label = rawMonth
    .slice(0, 3)
    .replace("okt", "oct")
    .replace("des", "dec")
    .replace("agu", "aug")
    .replace("mei", "may");
  const month = Number(label) || months.indexOf(label) + 1;
  if (
    year < 1970 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > new Date(Date.UTC(year, month, 0)).getUTCDate() ||
    +h > 23 ||
    +m > 59 ||
    +s > 59
  )
    return null;
  const offsets: Record<string, string> = {
    WIB: "+07:00",
    WITA: "+08:00",
    WIT: "+09:00",
    UTC: "Z",
  };
  const tz = zone?.toUpperCase() ?? "WIB";
  const date = [year, month, day].map((n) => String(n).padStart(2, "0")).join("-");
  const time = Date.parse(`${date}T${h.padStart(2, "0")}:${m}:${s}${offsets[tz] ?? tz}`);
  return Number.isFinite(time) && time <= receivedAt + 300000 ? time : null;
}

function conflictingStatus(lines: string[]) {
  return lines.some(
    (line, index) =>
      rejectedReceipt.test(line) &&
      (index < 4 ||
        /^(?:failed|declined|gagal|pending|ditolak|cancelled|status|payment|transaction|transaksi|pembayaran|transfer)\b/i.test(
          line,
        ) ||
        /^status\b/i.test(lines[index - 1])),
  );
}

export function receiptReference(
  from: string,
  kind: "incoming" | "payment" | "refund",
  id: string,
) {
  return `receipt:${from.toLowerCase()}:${kind}:${id}`;
}

function extract(email: Readonly<EmailPayload>, lines: string[]): ParsedTransaction | null {
  const { subject, receivedAt } = email;
  if (!lines.length || lines.length > 4000) return null;
  const times = new Set<string>();
  const totals = new Set<string>(),
    amounts = new Set<string>(),
    names = new Set<string>(),
    senders = new Set<string>(),
    recipients = new Set<string>(),
    dates = new Set<string>(),
    references = new Set<string>();
  let refund = /\b(refund(?:ed)?|pengembalian dana)\b/i.test(subject);
  let incoming =
    /\b(money received|you received|transaksi masuk|dana diterima|incoming transfer|transfer received|transfer masuk|dana masuk|uang masuk|credited|menerima (?:transfer|dana|uang))\b/i.test(
      subject,
    );
  let outgoing = /\b(you sent|you paid|transfer keluar|outgoing transfer|debited)\b/i.test(subject);
  let settled =
    /\b(receipt|struk|bukti (?:bayar|pembayaran|transfer)|paid|successful|completed|berhasil|sukses|lunas|debited|refunded|charged|payment received|pembayaran diterima|payment confirmation|you sent)\b/i.test(
      subject,
    ) || incoming;
  let transfer = false;
  for (const [index, line] of lines.entries()) {
    if (line.length > 600) continue;
    if (
      /^(?:status(?: transaksi| pembayaran)?[ :]*|(?:payment|purchase|transaction|transfer|refund|pembayaran|transaksi|pengembalian dana) (?:was |telah |has been )?)?(?:berhasil|sukses|lunas|dibayar|success(?:ful)?|completed|paid|settled|refunded)[.!]?$/i.test(
        line,
      )
    )
      settled = true;
    if (
      /^(?:refund (?:completed|successful|processed)|pengembalian dana berhasil|refunded)\b/i.test(
        line,
      )
    )
      refund = true;
    if (/^(?:transfer masuk|dana masuk|uang masuk|you received|incoming transfer)\b/i.test(line))
      incoming = settled = true;
    const field =
      /^([a-z .]{2,42}?)\s+((?:[a-z]{2,3}\.?|[€£]|[A-Z]\$)?\s*\d[\d.,]*(?:\s+[a-z]{3})?)$/i.exec(
        line,
      ) ?? /^([^:]{2,42}?)(?:\s*:\s*(.*))?$/.exec(line);
    if (field) {
      const key = field[1].trim().toLowerCase();
      const value = (field[2] || lines[index + 1] || "").replace(/^:\s*/, "").trim();
      if (
        /^(?:total(?: (?:bayar|pembayaran|dibayar|dibayarkan|transaksi|transfer|payment|paid|charged|amount|debit))?|grand total|jumlah (?:dibayar|pembayaran)|amount (?:paid|charged|debited|refunded)|refund amount|nominal pengembalian|total yang dibayar|jumlah yang dibayarkan|total tagihan dibayar)$/.test(
          key,
        )
      ) {
        totals.add(value);
        if (/refund|pengembalian/.test(key)) refund = true;
        if (/paid|charged|debited|dibayar|refunded/.test(key)) settled = true;
      } else if (
        /^(?:amount|nominal|jumlah|(?:nominal|jumlah|nilai) (?:transaksi|transfer|pembayaran)|(?:transaction|payment|transfer) amount)$/.test(
          key,
        )
      )
        amounts.add(value);
      else if (
        /^(?:nama pengirim|pengirim|sender(?: name)?|received from|dari|transfer dari|transfer from)$/.test(
          key,
        )
      ) {
        senders.add(value);
        if (/^(?:received from|transfer dari|transfer from)$/.test(key)) incoming = true;
      } else if (
        /^(?:nama penerima dana|nama tujuan|tujuan transfer|nama tujuan transfer|penerima|nama penerima|tujuan|transfer ke|recipient(?: name)?|beneficiary(?: name)?|transfer to|sent to)$/.test(
          key,
        )
      ) {
        recipients.add(value);
        if (/^(?:transfer ke|transfer to|sent to|beneficiary)/.test(key)) transfer = true;
      } else if (
        /^(?:merchant(?: name)?|nama merchant|merchant description|tempat transaksi|nama penjual|nama gerai|toko|nama toko|penjual|seller|payment to|paid to|payee|pembayaran ke|bayar ke|paid at|pembayaran di|sold by|store|store name)$/.test(
          key,
        )
      ) {
        names.add(value);
      } else if (
        /^(?:time|jam|waktu|transaction time|waktu transaksi)$/.test(key) &&
        /^\d{1,2}[:.]\d{2}(?:[:.]\d{2})?(?: (?:WIB|WITA|WIT|UTC))?$/i.test(value)
      )
        times.add(value);
      else if (
        /^(?:tanggal(?: dan waktu)?(?: transaksi| pembayaran| transfer)?|waktu(?: transaksi| pembayaran| transfer)?|transaction (?:date|time|date and time)|payment date|date paid|date)$/.test(
          key,
        )
      )
        dates.add(value);
      else if (
        /^(?:transaction (?:id|reference)|payment id|refund id|id (?:transaksi|pembayaran)|nomor referensi|no\.? referensi|reference(?: number| id)?|receipt (?:number|id))$/.test(
          key,
        ) &&
        /^[a-z0-9][\w./-]{4,95}$/i.test(value) &&
        /\d/.test(value)
      )
        references.add(value);
    }
    const sentence =
      /^(you paid|your payment of|you sent|you received|you were refunded|(?:kamu|anda) (?:telah )?(?:membayar|mengirim|menerima(?: transfer| dana| uang)?)(?: sebesar)?|pembayaran(?: sebesar)?|transfer(?: sebesar)?) (.{2,35}?) (to|from|ke|kepada|di|dari) (.{2,120}?)(?: (?:was successful|has been completed|(?:telah )?berhasil))?[.!]?$/i.exec(
        line,
      );
    if (sentence) {
      totals.add(sentence[2]);
      names.add(sentence[4]);
      if (/refunded/i.test(sentence[1])) refund = true;
      else if (/received|menerima/i.test(sentence[1]) || /^(from|dari)$/i.test(sentence[3])) {
        if (!/^(from|dari)$/i.test(sentence[3]) || /paid|sent|membayar|mengirim/i.test(sentence[1]))
          return null;
        incoming = true;
      } else outgoing = true;
      if (/sent|mengirim|transfer/i.test(sentence[1])) transfer = true;
      if (
        /^(you|kamu|anda) /i.test(line) ||
        /(?:berhasil|was successful|has been completed)[.!]?$/i.test(line)
      )
        settled = true;
    }
  }
  // A receipt can name both parties. Only select one when we know which side the Owner is on.
  if (!incoming && !outgoing && !refund && senders.size) {
    if (recipients.size || names.size) return null;
    incoming = true;
  }
  if (incoming || refund) {
    for (const sender of senders) names.add(sender);
  } else {
    for (const recipient of recipients) names.add(recipient);
  }
  if (
    !settled ||
    ((incoming || refund) && outgoing) ||
    names.size > 1 ||
    dates.size > 1 ||
    references.size > 1
  )
    return null;
  const values = totals.size ? totals : amounts;
  if (values.size !== 1) return null;
  const amount = money([...values][0]);
  if (!amount) return null;
  const counterparty =
    [...names][0] ??
    /^(?:your )?(?:receipt from|payment to|purchase at|refund from|struk dari|bukti pembayaran di) (.{2,120})$/i.exec(
      subject,
    )?.[1];
  if (
    !counterparty ||
    counterparty.length > 120 ||
    !/\p{L}/u.test(counterparty) ||
    /[<>@\p{Cc}\p{Cf}]|https?:|\d{7}|^(?:amount|total|status|tanggal|nominal)\b/iu.test(
      counterparty,
    )
  )
    return null;
  if (times.size > 1) return null;
  const date = [...dates][0];
  const occurredAt = date
    ? timestamp(times.size ? date + " " + [...times][0] : date, receivedAt)
    : receivedAt;
  if (occurredAt === null) return null;
  const reference = [...references][0];
  const kind = refund ? "refund" : incoming ? "incoming" : "payment";
  return {
    ...amount,
    counterparty,
    occurredAt,
    direction: kind === "payment" ? "debit" : "credit",
    ...(kind === "incoming" ? { incoming: true } : {}),
    ...(kind === "payment" && (transfer || /\btransfer\b/i.test(subject))
      ? { bankTransfer: true }
      : {}),
    ...(reference ? { reference: receiptReference(email.from, kind, reference) } : {}),
  };
}

export function parseReceipt(email: Readonly<EmailPayload>) {
  const plainLines = linesOf(email.text ?? "", false);
  const htmlLines = linesOf(email.html ?? "", true);
  // A failure in either MIME alternative overrides a receipt heading in the other.
  if (conflictingStatus(plainLines) || conflictingStatus(htmlLines)) return null;
  const plain = extract(email, plainLines);
  const html = extract(email, htmlLines);
  if (!plain || !html) return html ?? plain;
  if (
    plain.amountMinor !== html.amountMinor ||
    plain.currency !== html.currency ||
    plain.direction !== html.direction ||
    plain.incoming !== html.incoming ||
    plain.counterparty.toLowerCase() !== html.counterparty.toLowerCase() ||
    (plain.reference && html.reference && plain.reference !== html.reference) ||
    (plain.occurredAt !== email.receivedAt &&
      html.occurredAt !== email.receivedAt &&
      plain.occurredAt !== html.occurredAt)
  )
    return null;
  return {
    ...plain,
    ...html,
    occurredAt: html.occurredAt === email.receivedAt ? plain.occurredAt : html.occurredAt,
  };
}
