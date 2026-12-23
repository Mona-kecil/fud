import { Minor, type Money } from "./model.ts";

const zeroDecimal = new Set(["JPY", "KRW", "VND", "CLP", "ISK", "UGX", "XAF", "XOF"]);

const threeDecimal = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);

export const knownCurrencies: ReadonlySet<string> = new Set(
  (
    "AED AUD BDT BGN BHD BND BRL CAD CHF CLP CNY COP CZK DKK EGP EUR GBP HKD HUF IDR ILS INR ISK JOD JPY KES KHR KRW KWD " +
    "LAK LKR MAD MMK MOP MXN MYR NGN NOK NPR NZD OMR PEN PHP PKR PLN QAR RON RUB SAR SEK SGD THB TND TRY TWD UAH UGX USD " +
    "VND XAF XOF ZAR"
  ).split(" "),
);

export const decimalsOf = (currency: string) =>
  zeroDecimal.has(currency) ? 0 : threeDecimal.has(currency) ? 3 : 2;

const grouped = (whole: string, mark: string) =>
  new RegExp(`^\\d{1,3}(?:\\${mark}\\d{3})+$`).test(whole);

export function parseNumber(token: string, decimals: number): Minor | null {
  if (/^[.,]|[.,]$/.test(token)) return null;
  const dots = token.split(".").length - 1;
  const commas = token.split(",").length - 1;
  let whole = token;
  let fraction = "";
  if (dots && commas) {
    const decimalMark = token.lastIndexOf(".") > token.lastIndexOf(",") ? "." : ",";
    const groupMark = decimalMark === "." ? "," : ".";
    const at = token.lastIndexOf(decimalMark);
    whole = token.slice(0, at);
    fraction = token.slice(at + 1);
    if (whole.includes(decimalMark) || (whole.includes(groupMark) && !grouped(whole, groupMark)))
      return null;
    whole = whole.replaceAll(groupMark, "");
  } else if (dots || commas) {
    const mark = dots ? "." : ",";
    const at = token.lastIndexOf(mark);
    const head = token.slice(0, at);
    const tail = token.slice(at + 1);
    const repeated = dots + commas > 1;
    // A dinar has a thousand parts, so `1.500` is one and a half. `1,500` may be that or
    // fifteen hundred, and a guess would post a wrong sum.
    const short = tail.length === 3 && head !== "0" && head.length >= 1 && head.length <= 3;
    if (short && !repeated && decimals === 3 && mark === ",") return null;
    if (repeated) {
      if (!grouped(token, mark)) return null;
      whole = token.replaceAll(mark, "");
    } else if (short && decimals !== 3) {
      whole = head + tail;
    } else {
      whole = head;
      fraction = tail;
    }
  }
  if (!/^\d+$/.test(whole) || (fraction !== "" && !/^\d+$/.test(fraction))) return null;
  if (fraction.length > decimals && /[1-9]/.test(fraction.slice(decimals))) return null;
  const value = Number(whole + fraction.padEnd(decimals, "0").slice(0, decimals));
  return Number.isSafeInteger(value) ? Minor.make(value) : null;
}

const marker = /^(?:(rp)\.?|([a-z]{3}))$/i;

function currencyOf(word: string | undefined): string | null {
  const match = word ? marker.exec(word) : null;
  if (!match) return null;
  if (match[1]) return "IDR";
  const code = match[2]!.toUpperCase();
  return knownCurrencies.has(code) ? code : null;
}

const units: Record<string, number> = {
  nol: 0,
  kosong: 0,
  satu: 1,
  dua: 2,
  tiga: 3,
  empat: 4,
  lima: 5,
  enam: 6,
  tujuh: 7,
  delapan: 8,
  sembilan: 9,
};
const scales: Record<string, number> = {
  ribu: 1e3,
  juta: 1e6,
  miliar: 1e9,
  milyar: 1e9,
  triliun: 1e12,
};
const filler = new Set(["rupiah", "rp", "sebesar", "senilai", "seharga", "dan"]);

function expandSePrefix(token: string): string {
  if (token === "sepuluh") return "satu puluh";
  if (token === "sebelas") return "satu belas";
  const scaled = /^se(ratus|ribu|juta|miliar|milyar|triliun)$/.exec(token);
  return scaled ? `satu ${scaled[1]}` : token;
}

export function parseSpokenNumber(text: string): number | null {
  const tokens = text
    .toLowerCase()
    .replace(/[.,;:!?]+$/g, "")
    .split(/\s+/)
    .filter((token) => token && !filler.has(token));
  if (!tokens.length) return null;
  let finishedScaleGroups = 0;
  let belowThousand = 0;
  let pendingUnit = 0;
  for (const token of tokens) {
    if (/^\d+$/.test(token)) {
      pendingUnit = Number(token);
      continue;
    }
    for (const word of expandSePrefix(token).split(" ")) {
      const unit = units[word];
      const scale = scales[word];
      if (unit !== undefined) pendingUnit = unit;
      else if (word === "belas") {
        belowThousand += (pendingUnit || 1) + 10;
        pendingUnit = 0;
      } else if (word === "puluh") {
        belowThousand += (pendingUnit || 1) * 10;
        pendingUnit = 0;
      } else if (word === "ratus") {
        belowThousand += (pendingUnit || 1) * 100;
        pendingUnit = 0;
      } else if (scale !== undefined) {
        finishedScaleGroups += (belowThousand + pendingUnit || 1) * scale;
        belowThousand = 0;
        pendingUnit = 0;
      } else return null;
    }
  }
  const total = finishedScaleGroups + belowThousand + pendingUnit;
  return Number.isSafeInteger(total) ? total : null;
}

const abbreviations: Record<string, number> = { rb: 1e3, jt: 1e6 };
const scaledFigure =
  /^\s*(?:rp\.?\s*)?(\d+(?:[.,]\d+)?)\s*(ribu|juta|miliar|milyar|triliun|rb|jt)\b\s*(?:rupiah)?\s*$/i;

function scaledRupiah(text: string): Money | null | undefined {
  const match = scaledFigure.exec(text);
  if (!match) return undefined;
  const [whole = "", fraction = ""] = match[1]!.replace(",", ".").split(".");
  const word = match[2]!.toLowerCase();
  const scale = abbreviations[word] ?? scales[word]!;
  const places = fraction.length;
  const digits = Number(whole + fraction) * scale;
  const rupiah = digits / 10 ** places;
  if (!Number.isInteger(rupiah) || !Number.isSafeInteger(rupiah * 100)) return null;
  return { amount: Minor.make(rupiah * 100), currency: "IDR" };
}

const scaleAfter = /^\s*(?:ribu|juta|miliar|milyar|triliun|rb|jt)\b/i;
// `satu` alone is a count. A spoken sum names its currency or its scale.
const saysMoney = /\b(?:rupiah|rp|(?:se)?(?:ribu|juta|miliar|milyar|triliun))\b/i;

function spokenRupiah(spoken: string): Money | null {
  if (!saysMoney.test(spoken)) return null;
  const value = parseSpokenNumber(spoken);
  return value === null || !Number.isSafeInteger(value * 100)
    ? null
    : { amount: Minor.make(value * 100), currency: "IDR" };
}

const dash = "[-\\u2012-\\u2015\\u2212]";
const markers = `(?:rp\\.?|${[...knownCurrencies].join("|")})`;
// A minus against the number or its marker, or one that opens the text, a cell or a value.
// `Total - Rp 5.000` and `Total-Rp 5.000` use a dash to separate. `*` and `•` hide digits.
const noAmount = new RegExp(
  `(?:${dash}|[*•]|(?:(?<![\\p{L}\\p{N}])${dash}|(?:^|[(:=|])\\s*${dash}\\s*)${markers}\\s*[:=]?)$`,
  "iu",
);

const textBefore = (text: string, number: RegExpExecArray) => text.slice(0, number.index).trimEnd();
const textAfter = (text: string, number: RegExpExecArray) =>
  text.slice(number.index + number[0].length);

/** A marker and where it starts, so two figures can tell whether they share one. */
type Marker = { currency: string; at: number };

function markerOf(word: string | undefined, at: number): Marker | null {
  const currency = currencyOf(word);
  return currency ? { currency, at } : null;
}

// A marker may hang on a label, as in `(Rp`, `+Rp`, `Total:Rp` and `Debit/Rp`, or carry a
// unit: `IDR/bulan`.
function markedBefore(text: string, number: RegExpExecArray): Marker | null {
  const head = textBefore(text, number);
  const word = head
    .split(/\s+/)
    .pop()
    ?.split(/[:=(/+]|(?<=\p{L})-/u)
    .filter(Boolean)
    .pop();
  return markerOf(word, word ? head.lastIndexOf(word) : 0);
}

function markedAfter(text: string, number: RegExpExecArray): Marker | null {
  const tail = textAfter(text, number);
  const word = tail
    .trim()
    .split(/\s+/)[0]
    ?.split("/")[0]
    ?.replace(/[.,;:)]+$/, "");
  return markerOf(word, text.length - tail.trimStart().length);
}

const markerBeside = (text: string, number: RegExpExecArray) =>
  markedBefore(text, number) ?? markedAfter(text, number);

/** The one figure that can be the price, or none. A guess would post a wrong sum. */
function only(numbers: ReadonlyArray<RegExpExecArray>): RegExpExecArray | null {
  if (numbers.length === 1) return numbers[0]!;
  // `5 IDR 50,000.00`: one of the two is written like money.
  const written = numbers.filter((number) => /[.,]/.test(number[0]));
  return written.length === 1 ? written[0]! : null;
}

export function parseMoney(text: string, defaultCurrency?: string): Money | null {
  const scaled = scaledRupiah(text);
  if (scaled !== undefined) return scaled;
  const numbers = [...text.matchAll(/\d[\d.,]*\d|\d/g)];
  if (!numbers.length) return spokenRupiah(text);
  const marked = numbers.filter((number) => markerBeside(text, number));
  const inScale = (number: RegExpExecArray) => scaleAfter.test(textAfter(text, number));
  if (marked.length > 1 && marked.some(inScale)) return null;
  // `Pulsa 50 ribu IDR 51,500.00` names a product, then prices it.
  if (marked.length ? marked.some(inScale) : numbers.some(inScale)) {
    const first = numbers[0]!;
    if (noAmount.test(textBefore(text, first))) return null;
    if ((markerBeside(text, first)?.currency ?? "IDR") !== "IDR") return null;
    return spokenRupiah(text) ?? spokenRupiah(text.slice(first.index));
  }
  // `Rp 50000 Biaya Rp 2.500` marks two figures. Only figures that share a marker compete.
  if (new Set(marked.map((number) => markerBeside(text, number)!.at)).size > 1) return null;
  const number = only(marked.length ? marked : numbers);
  if (!number || noAmount.test(textBefore(text, number))) return null;
  const currency = markerBeside(text, number)?.currency ?? defaultCurrency;
  if (!currency) return null;
  const amount = parseNumber(number[0], decimalsOf(currency));
  return amount === null ? null : { amount, currency };
}

const groupThousands = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");

export function formatAmount(amount: number, currency = "IDR"): string {
  const absolute = Math.abs(amount);
  if (currency === "IDR") return `Rp ${groupThousands(String(Math.round(absolute / 100)))}`;
  const decimals = decimalsOf(currency);
  const digits = String(absolute).padStart(decimals + 1, "0");
  const whole = groupThousands(digits.slice(0, digits.length - decimals));
  return `${currency} ${decimals ? `${whole},${digits.slice(-decimals)}` : whole}`;
}

export function formatNet(amount: number, currency = "IDR"): string {
  const shown = formatAmount(amount, currency);
  const zero = currency === "IDR" ? Math.round(Math.abs(amount) / 100) === 0 : amount === 0;
  return amount < 0 && !zero ? `−${shown}` : shown;
}

export function formatIdrCompact(amount: number): string {
  const sign = amount < 0 ? "−" : "";
  const rupiah = Math.abs(amount) / 100;
  if (rupiah >= 1_000_000) {
    const digits = rupiah >= 10_000_000 ? 1 : 2;
    const scale = 10 ** digits;
    const [whole = "", fraction] = String(Math.round((rupiah / 1_000_000) * scale) / scale).split(
      ".",
    );
    return `${sign}Rp ${groupThousands(whole)}${fraction ? `,${fraction}` : ""} jt`;
  }
  if (rupiah >= 1_000) return `${sign}Rp ${Math.round(rupiah / 1_000)} rb`;
  return `${sign}Rp ${Math.round(rupiah)}`;
}
