// Money to rupiah in whole-number arithmetic. No floats.
import { Minor, type Money } from "./model.ts";
import { decimalsOf } from "./money.ts";

const decimalRate = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;

/** Non-negative numerator over a positive denominator, rounded half up. */
const roundHalfUp = (numerator: bigint, denominator: bigint) =>
  (2n * numerator + denominator) / (2n * denominator);

const tens = (places: number) => 10n ** BigInt(places);

/** `rate` is rupiah for one whole unit of the currency, as a decimal. Null when it cannot hold. */
export function toIdr(money: Money, rate: string): Minor | null {
  const match = decimalRate.exec(rate);
  if (!match || money.amount < 0) return null;
  const [, whole = "", fraction = "", exponent = "0"] = match;
  const scale = fraction.length - Number(exponent);
  if (Math.abs(scale) > 30) return null;
  const rupiah = BigInt(whole + fraction) * tens(Math.max(-scale, 0));
  if (rupiah === 0n) return null;
  const idr = roundHalfUp(
    BigInt(money.amount) * rupiah * tens(decimalsOf("IDR")),
    tens(Math.max(scale, 0)) * tens(decimalsOf(money.currency)),
  );
  return idr <= BigInt(Number.MAX_SAFE_INTEGER) ? Minor.make(Number(idr)) : null;
}

const ratePlaces = 10;

/** The rate a stated rupiah amount implies, to ten places. None comes from nothing, or less. */
export function impliedRate(money: Money, idr: Minor): string | null {
  if (money.amount <= 0 || idr <= 0) return null;
  const digits = String(
    roundHalfUp(
      BigInt(idr) * tens(decimalsOf(money.currency)) * tens(ratePlaces),
      BigInt(money.amount) * tens(decimalsOf("IDR")),
    ),
  ).padStart(ratePlaces + 1, "0");
  const fraction = digits.slice(-ratePlaces).replace(/0+$/, "");
  return digits.slice(0, -ratePlaces) + (fraction && `.${fraction}`);
}
