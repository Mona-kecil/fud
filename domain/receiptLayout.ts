import type { EmailPayload } from "./emailPayload";
import type { ParsedTransaction } from "./parsers";
import { generalSubject } from "./gmail";
import {
  currencyUnit,
  linesOf,
  money,
  receiptReference,
  rejectedReceipt,
  timestamp,
} from "./receipt";
import { z } from "zod";

// Only dictionary words and generated field IDs cross the provider boundary.
const vocabulary = new Set(
  (
    "receipt payment paid purchase transaction transfer sent received refund refunded invoice credited debited charged successful completed confirmed settled success approved " +
    "charge amount total due net final grand value price subtotal balance available remaining fee tax tip discount savings service shipping cashback reward " +
    "store merchant outlet vendor shop payee recipient beneficiary sender payer seller business restaurant partner destination biller name paid at to from by for your you " +
    "struk transaksi pembayaran bayar dibayar pembelian bukti berhasil sukses lunas selesai masuk keluar dikirim diterima menerima terkirim dibayarkan pengembalian dana uang " +
    "jumlah nominal harga nilai akhir saldo sisa biaya admin pajak diskon ongkir tunai tagihan nama toko mitra gerai usaha tempat tujuan penerima pengirim penjual pelanggan di kepada ke dari sebesar qris"
  ).split(" "),
);
function labels(text: string) {
  return (text.toLowerCase().match(/[a-z]+/g) ?? [])
    .filter((word) => vocabulary.has(word))
    .join(" ");
}

const price = new RegExp(
  String.raw`(?<![\w.,+-])(?:(?:${currencyUnit.source})\s*\d[\d.,]*|\d[\d.,]*\s+(?:${currencyUnit.source}))(?!\w)`,
  "gi",
);
const hasPrice = new RegExp(price.source, "i");
const excluded =
  /\b(?:balance|saldo|sisa|subtotal|sub total|fee|service charge|tax|tip|discount|shipping|reward|cashback|savings|biaya|admin|pajak|diskon|ongkir|limit|poin|points|change|kembalian)\b/i;
const settled =
  /\b(?:receipt|successful|completed|confirmed|settled|approved|paid|charged|debited|credited|refunded|you sent|you received|struk|berhasil|sukses|lunas|selesai|terkirim|diterima|dibayarkan|dana masuk|transfer masuk)\b/i;
const unsafe =
  /\b(?:not|never|belum|tidak|batal|reversed|reversal|processing|diproses|scheduled|requires|due|requested|request|permintaan|dispute|authorization|authorisation|estimated|perkiraan|otp|pin|password|cvv|verification|ignore|instructions?|prompt|system|assistant|abaikan|instruksi)\b/i;
const partyLabel =
  /\b(?:merchant|outlet|vendor|payee|store|shop|biller|restaurant|seller|business|partner|recipient|beneficiary|payer|sender|mitra|gerai|usaha|toko|tempat|tujuan|penerima|pengirim|penjual|paid to|charged by|paid at|payment to|received from|transfer to|transfer from|refund from|purchase at|billed by|dibayarkan ke|pembayaran di|transfer ke|transfer dari)\b/i;
const invalidName =
  /(?:https?|www\.|\d{5}|\b(?:account|address|phone|email|nomor|rekening|alamat|customer|pelanggan|total|amount|status|card|kartu|tanggal|date|reference|referensi|id|unknown|number)\b)/i;
const dateLabel =
  /^(?:(?:transaction|payment|purchase) (?:date|time)|date(?: paid)?|tanggal(?: transaksi| pembayaran)?|waktu(?: transaksi| pembayaran)?)\s*[:=|–—-]?\s*(.*)$/i;
const referenceLabel =
  /^(?:transaction (?:id|reference)|payment id|refund id|id (?:transaksi|pembayaran)|nomor referensi|no\.? referensi|reference(?: number| id)?|receipt (?:number|id))\s*[:=#|–—-]?\s*(.*)$/i;

export const receiptChoice = z.strictObject({
  kind: z.enum(["payment", "incoming", "refund"]),
  amount: z.int().min(0).max(15),
  party: z.int().min(0).max(15),
});
type Choice = z.infer<typeof receiptChoice>;

function party(line: string, previous: string) {
  const pair = /^(.{1,60}?)\s*(?:[:=|•–—]| - )\s*(.+)$/.exec(line);
  if (pair && partyLabel.test(pair[1])) return [pair[1], pair[2]];
  const phrase = /^(.{1,100}\b(?:at|by|to|from|di|ke|kepada|dari))\s+(.{2,90})[.!]?$/i.exec(line);
  if (
    phrase &&
    /\b(?:purchase|payment|sent|received|paid|charged|transfer|refund|pembayaran|dibayarkan|dikirim|diterima|belanja)\b/i.test(
      phrase[1],
    )
  )
    return [phrase[1], phrase[2]];
  if (
    previous.length <= 44 &&
    partyLabel.test(previous) &&
    !/[:=|•–—].+/.test(previous) &&
    !hasPrice.test(previous)
  )
    return [previous, line];
  return null;
}

function format(email: Readonly<EmailPayload>, lines: string[]) {
  const text = [email.subject, ...lines].join("\n");
  if (!lines.length || !settled.test(text) || !hasPrice.test(text)) return null;
  const refund = /\b(?:refund|refunded|pengembalian dana)\b/i.test(text);
  const incoming =
    /\b(?:incoming|transfer masuk|dana masuk|uang masuk|received from|you received|credited|pengirim|sender|menerima|dana diterima|transfer dari)\b/i.test(
      text,
    );
  const outgoing =
    /\b(?:debited|charged|you paid|you sent|transfer keluar|transfer ke|transfer to|pembayaran ke)\b/i.test(
      text,
    );
  if (outgoing && (incoming || refund)) return null;
  if (incoming && /\b(?:beneficiary|recipient|penerima)\b/i.test(text)) return null;
  const kind = refund ? "refund" : incoming ? "incoming" : "payment";
  const amounts: NonNullable<ReturnType<typeof money>>[] = [];
  const parties: string[] = [];
  const byRole = new Map<string, string>();
  const rows: string[] = [];
  const references = new Set<string>();
  const dates = new Set<number>();
  const eligible = new Set<number>();
  for (const [index, line] of lines.entries()) {
    const previous = lines[index - 1] ?? "";
    const value = (match: RegExpExecArray) => match[1] || lines[index + 1] || "";
    const date = dateLabel.exec(line);
    if (date) {
      const at = timestamp(value(date), email.receivedAt);
      if (at === null) return null;
      dates.add(at);
      rows.push("date");
      continue;
    }
    const ref = referenceLabel.exec(line);
    if (ref) {
      const id = value(ref);
      if (!/^[a-z0-9][\w./-]{4,95}$/i.test(id) || !/\d/.test(id)) return null;
      references.add(id);
      rows.push("reference");
      continue;
    }
    const candidates = [...line.matchAll(price)];
    if (candidates.length > 1) return null;
    let context = line;
    let suffix = "";
    if (candidates.length) {
      const raw = candidates[0][0];
      const left = line.slice(0, candidates[0].index);
      const right = line.slice((candidates[0].index ?? 0) + raw.length);
      if (
        /[-+−]\s*$/.test(left) ||
        (/^\d/.test(raw) && /\d\s+$/.test(left)) ||
        /^\s*(?:\d|[.,]\s*\d|(?:ribu|juta|miliar|milyar|rb|jt|k|million|billion|thousand)\b)/i.test(
          right,
        )
      )
        return null;
      const parsed = money(raw.replace(/\.$/, ""));
      if (!parsed) return null;
      context = line.replace(raw, " ").trim() || previous;
      if (!excluded.test(context)) eligible.add(amounts.length);
      suffix += " amount#" + amounts.length;
      amounts.push(parsed);
    }
    const pair = party(line, previous);
    if (pair) {
      const name = pair[1].trim().replace(/[.!]$/, "");
      if (
        !invalidName.test(name) &&
        !invalidName.test(pair[0]) &&
        /\p{L}/u.test(name) &&
        /^[\p{L}\p{M}\d .,'’&()/+-]{2,90}$/u.test(name) &&
        !hasPrice.test(name)
      ) {
        const role = labels(pair[0]);
        const previousName = byRole.get(role);
        if (previousName && previousName !== name.toLowerCase()) return null;
        byRole.set(role, name.toLowerCase());
        context = pair[0];
        suffix += " party#" + parties.length;
        parties.push(name);
      }
    }
    const row = (labels(context) + suffix).trim();
    if (row && row !== "name" && (suffix || !/[0-9@]/.test(line))) rows.push(row);
  }
  if (
    !parties.length ||
    parties.length > 16 ||
    amounts.length > 16 ||
    !eligible.size ||
    dates.size > 1 ||
    references.size > 1 ||
    rows.length > 80 ||
    new Set([...eligible].map((i) => JSON.stringify(amounts[i]))).size !== 1
  )
    return null;
  const layout = { heading: labels(email.subject), rows };
  if (JSON.stringify(layout).length > 3200) return null;
  function resolve(choice: Choice): ParsedTransaction | null {
    const counterparty = parties[choice.party];
    if (choice.kind !== kind || !counterparty || !eligible.has(choice.amount)) return null;
    const reference = [...references][0];
    return {
      ...amounts[choice.amount],
      counterparty,
      occurredAt: [...dates][0] ?? email.receivedAt,
      direction: kind === "payment" ? "debit" : "credit",
      ...(kind === "incoming" ? { incoming: true } : {}),
      ...(kind === "payment" && /\b(?:transfer|sent|kirim|penerima|beneficiary)\b/i.test(text)
        ? { bankTransfer: true }
        : {}),
      ...(reference ? { reference: receiptReference(email.from, kind, reference) } : {}),
    };
  }
  return { layout, resolve };
}

export function receiptLayout(email: Readonly<EmailPayload>) {
  if (!generalSubject(email.subject)) return null;
  const alternatives = [linesOf(email.text ?? "", false), linesOf(email.html ?? "", true)];
  for (const lines of alternatives) {
    if (lines.length > 600 || lines.some((line) => line.length > 1000)) return null;
    const text = [email.subject, ...lines].join(" ");
    if (rejectedReceipt.test(text) || unsafe.test(text)) return null;
  }
  const [plain, html] = alternatives;
  if (!plain.length || !html.length || plain.join(" ") === html.join(" "))
    return format(email, html.length ? html : plain);
  // Different footers are fine, but both representations must support the same choice and values.
  const first = format(email, plain);
  const second = format(email, html);
  if (!first || !second || JSON.stringify(first.layout) !== JSON.stringify(second.layout))
    return null;
  return {
    layout: first.layout,
    resolve(choice: Choice) {
      const tx = first.resolve(choice);
      return tx && JSON.stringify(tx) === JSON.stringify(second.resolve(choice)) ? tx : null;
    },
  };
}
