import { parseSpokenNumber } from "./numberwords";

const zeroDecimal = new Set(["JPY", "KRW", "VND", "CLP", "ISK", "UGX", "XAF", "XOF"]);
export const decimalsOf = (currency: string) => (zeroDecimal.has(currency) ? 0 : 2);

export type Money = { amount: number; currency: string };

export function parseNumber(token: string, decimals: number): number {
  const dots = (token.match(/\./g) ?? []).length;
  const commas = (token.match(/,/g) ?? []).length;
  let whole = token;
  let fraction = "";
  if (dots && commas) {
    const mark = token.lastIndexOf(".") > token.lastIndexOf(",") ? "." : ",";
    const at = token.lastIndexOf(mark);
    whole = token.slice(0, at).replace(/[.,]/g, "");
    fraction = token.slice(at + 1);
  } else if (dots || commas) {
    const mark = dots ? "." : ",";
    const at = token.lastIndexOf(mark);
    const tail = token.slice(at + 1);
    if (isThousandsGrouping(dots + commas, tail)) whole = token.replace(/[.,]/g, "");
    else {
      whole = token.slice(0, at);
      fraction = tail;
    }
  }
  if (!/^\d+$/.test(whole) || (fraction !== "" && !/^\d+$/.test(fraction)))
    throw new Error(`Not an amount: ${token}`);
  if (fraction.length > decimals && /[1-9]/.test(fraction.slice(decimals)))
    throw new Error(`Too many decimals: ${token}`);
  const value = Number(whole + fraction.padEnd(decimals, "0").slice(0, decimals));
  if (!Number.isSafeInteger(value)) throw new Error(`Amount too large: ${token}`);
  return value;
}

const isThousandsGrouping = (separatorCount: number, tail: string) => separatorCount > 1 || tail.length === 3;

const marker = /^(?:(rp)\.?|([a-z]{3}))$/i;

function currencyOf(word: string | undefined): string | null {
  const match = word ? marker.exec(word) : null;
  if (!match) return null;
  return match[1] ? "IDR" : match[2].toUpperCase();
}

const spokenRupiah = (spoken: string): Money => ({ amount: parseSpokenNumber(spoken) * 100, currency: "IDR" });

export function parseMoney(text: string, defaultCurrency?: string): Money {
  const number = /\d[\d.,]*\d|\d/.exec(text);
  if (!number) return spokenRupiah(text);
  if (/\d\s+(ribu|juta|miliar|milyar|triliun)\b/i.test(text)) return spokenRupiah(text.slice(number.index));
  const before = text.slice(0, number.index).trim().split(/\s+/).pop();
  const after = text.slice(number.index + number[0].length).trim().split(/\s+/)[0];
  const currency = currencyOf(before?.replace(/[:=]$/, "")) ?? currencyOf(after) ?? defaultCurrency;
  if (!currency) throw new Error(`No currency in: ${text}`);
  return { amount: parseNumber(number[0], decimalsOf(currency)), currency };
}

export type AmountTexts = {
  amountText: string;
  feeText?: string | null;
  totalText?: string | null;
  statedIdrText?: string | null;
};

export function resolveMoney(texts: AmountTexts): { money: Money; idr: number | null } {
  const amount = parseMoney(texts.amountText);
  let money = amount;
  if (texts.totalText) money = parseMoney(texts.totalText, amount.currency);
  else if (texts.feeText) {
    const fee = parseMoney(texts.feeText, amount.currency);
    if (fee.currency !== amount.currency) throw new Error("Fee currency differs from amount");
    money = { amount: amount.amount + fee.amount, currency: amount.currency };
  }
  const stated = texts.statedIdrText ? parseMoney(texts.statedIdrText, "IDR") : null;
  if (stated && stated.currency !== "IDR") throw new Error("Stated IDR text is not IDR");
  return { money, idr: money.currency === "IDR" ? null : (stated?.amount ?? null) };
}
