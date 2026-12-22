import { Minor, type Money } from "./model.ts";

const zeroDecimal = new Set(["JPY", "KRW", "VND", "CLP", "ISK", "UGX", "XAF", "XOF"]);

export const knownCurrencies: ReadonlySet<string> = new Set(
  (
    "AED AUD BDT BGN BHD BND BRL CAD CHF CLP CNY COP CZK DKK EGP EUR GBP HKD HUF IDR ILS INR ISK JPY KES KHR KRW KWD " +
    "LAK LKR MAD MMK MOP MXN MYR NGN NOK NPR NZD OMR PEN PHP PKR PLN QAR RON RUB SAR SEK SGD THB TRY TWD UAH UGX USD " +
    "VND XAF XOF ZAR"
  ).split(" "),
);

export const decimalsOf = (currency: string) => (zeroDecimal.has(currency) ? 0 : 2);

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
    if (repeated) {
      if (!grouped(token, mark)) return null;
      whole = token.replaceAll(mark, "");
    } else if (tail.length === 3 && head !== "0" && head.length >= 1 && head.length <= 3) {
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

const scaleAfterDigit = /\d\s+(?:ribu|juta|miliar|milyar|triliun)\b/i;

function spokenRupiah(spoken: string): Money | null {
  const value = parseSpokenNumber(spoken);
  return value === null || !Number.isSafeInteger(value * 100)
    ? null
    : { amount: Minor.make(value * 100), currency: "IDR" };
}

export function parseMoney(text: string, defaultCurrency?: string): Money | null {
  const scaled = scaledRupiah(text);
  if (scaled !== undefined) return scaled;
  const number = /\d[\d.,]*\d|\d/.exec(text);
  if (!number) return spokenRupiah(text);
  if (scaleAfterDigit.test(text))
    return spokenRupiah(text) ?? spokenRupiah(text.slice(number.index));
  const prefix = text.slice(0, number.index).trimEnd();
  if (/[-−]$/.test(prefix)) return null;
  const before = prefix.split(/\s+/).pop()?.replace(/[:=]$/, "");
  const after = text
    .slice(number.index + number[0].length)
    .trim()
    .split(/\s+/)[0]
    ?.replace(/[.,;:]+$/, "");
  const currency = currencyOf(before) ?? currencyOf(after) ?? defaultCurrency;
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
