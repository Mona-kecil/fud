import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect, test } from "vitest";
import { impliedRate, toIdr } from "./convert.ts";
import { minor } from "./fixtures.ts";
import { decimalsOf } from "./money.ts";

const foreign = gen.constantFrom("USD", "EUR", "MYR", "JPY", "KRW");
const amounts = gen.oneOf(
  gen.int({ min: 1, max: 20 }),
  gen.int({ min: 1, max: 1_000_000 }),
  gen.int({ min: 1, max: 10_000_000_000 }),
);
/** A rate as its digits over a power of ten. A rate ending in .5 makes halves common. */
const quoted = gen.oneOf(
  gen.record({
    digits: gen.oneOf(gen.int({ min: 1, max: 99 }), gen.int({ min: 1, max: 999_999_999 })),
    places: gen.int({ min: 0, max: 7 }),
    padded: gen.bool(),
  }),
  gen.record({
    digits: gen.constantFrom(5, 15, 25, 160_005),
    places: gen.constantFrom(1),
    padded: gen.bool(),
  }),
);

const decimalText = (digits: number, places: number, padded: boolean) => {
  const text = String(digits).padStart(places + 1, "0");
  const whole = text.slice(0, text.length - places);
  return places ? `${whole}.${text.slice(-places)}${padded ? "00" : ""}` : whole;
};

propTest(
  "convert: conversion to rupiah is the exact product, rounded half up to the sen",
  property(amounts, foreign, quoted, (amount, currency, { digits, places, padded }, cx) => {
    // amount is in minor units of the currency; one whole unit is worth digits / 10^places.
    const numerator = BigInt(amount) * BigInt(digits) * 100n;
    const denominator = 10n ** BigInt(places) * (decimalsOf(currency) === 0 ? 1n : 100n);
    const quotient = numerator / denominator;
    const twiceRest = 2n * (numerator % denominator);
    const expected = twiceRest >= denominator ? quotient + 1n : quotient;
    cx.collect(twiceRest === denominator ? "half" : "other");
    cx.collect(decimalsOf(currency) === 0 ? "zero-decimal" : "two-decimal");
    const got = toIdr(
      { amount: minor(amount), currency },
      decimalText(digits, places, padded),
    );
    const fits = expected <= BigInt(Number.MAX_SAFE_INTEGER);
    expect(got === null ? null : BigInt(got)).toBe(fits ? expected : null);
  })
    .cover("half", 1)
    .cover("zero-decimal", 20),
);

propTest(
  "convert: the rate a stated figure implies converts back to that figure",
  property(
    // Ten places of rate carry a figure back only below a hundred million whole units.
    gen.int({ min: 1, max: 99_000_000 }),
    foreign,
    gen.int({ min: 1, max: 100_000_000_000 }),
    (amount, currency, idr) => {
      const money = { amount: minor(amount), currency };
      const rate = impliedRate(money, minor(idr));
      // Ten places cannot hold a rate below one ten-billionth.
      if (rate !== "0") expect(toIdr(money, rate!), rate!).toBe(idr);
    },
  ),
);

test("no rate comes from a sum below zero, or from no rupiah", () => {
  expect(impliedRate({ amount: minor(-1_000), currency: "USD" }, minor(16_000))).toBeNull();
  expect(impliedRate({ amount: minor(1_000), currency: "USD" }, minor(0))).toBeNull();
});

test("no rate comes from a zero amount", () => {
  expect(impliedRate({ amount: minor(0), currency: "USD" }, minor(100))).toBeNull();
});
