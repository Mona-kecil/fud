import { decimalsOf } from "../core/money.ts";

// V1 stores every currency in hundredths. V2 stores a currency's own minor unit. Both
// multiply before they divide, since no float holds the tenth a dinar would need.
export const fromV1 = (amountMinor: number, currency: string) =>
  (amountMinor * 10 ** decimalsOf(currency)) / 100;

export const toV1 = (amount: number, currency: string) =>
  (amount * 100) / 10 ** decimalsOf(currency);

/** A V2 amount as text that `parseMoney` reads back to the same amount. */
export function amountText(amount: number, currency: string): string {
  const decimals = decimalsOf(currency);
  const digits = String(amount).padStart(decimals + 1, "0");
  // A dinar's three decimals after a comma would read back as thousands.
  const [group, mark] = decimals === 3 ? [",", "."] : [".", ","];
  const whole = digits.slice(0, digits.length - decimals).replace(/\B(?=(\d{3})+(?!\d))/g, group);
  return `${currency} ${whole}${decimals ? `${mark}${digits.slice(-decimals)}` : ""}`;
}
