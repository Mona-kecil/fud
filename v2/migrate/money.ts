import { decimalsOf } from "../core/money.ts";

/** V1 stores every currency in hundredths. V2 stores a currency's own minor unit. */
export const v1Scale = (currency: string) => 10 ** (2 - decimalsOf(currency));

/** A V2 amount as text that `parseMoney` reads back to the same amount. */
export function amountText(amount: number, currency: string): string {
  const decimals = decimalsOf(currency);
  const digits = String(amount).padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${currency} ${whole}${decimals ? `,${digits.slice(-decimals)}` : ""}`;
}
