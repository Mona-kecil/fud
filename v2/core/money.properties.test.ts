import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect } from "vitest";
import { formatAmount, parseMoney, parseNumber } from "./money.ts";

const grouped = (value: number, mark: string) =>
  String(value).replace(/\B(?=(\d{3})+(?!\d))/g, mark);

const rupiah = gen.oneOf(
  gen.int({ min: 0, max: 12 }),
  gen.int({ min: 995, max: 1005 }),
  gen.int({ min: 999_990, max: 1_000_010 }),
  gen.int({ min: 0, max: 50_000_000_000 }),
);

propTest(
  "money: formatting whole rupiah then parsing returns the same minor amount",
  property(rupiah, (whole, cx) => {
    cx.collect(whole < 1000 ? "no grouping" : "grouped");
    const minor = whole * 100;
    expect(parseMoney(formatAmount(minor))).toEqual({ amount: minor, currency: "IDR" });
  }).cover("grouped", 30),
);

const renderings = gen.record({
  whole: rupiah,
  sen: gen.int({ min: 0, max: 99 }),
  withFraction: gen.bool(),
  idMarker: gen.constantFrom("Rp", "Rp ", "Rp.", "IDR ", "IDR"),
  enMarker: gen.constantFrom("IDR ", "IDR", "Rp ", "Rp"),
});

propTest(
  "money: id-ID and en renderings of one amount parse to the same minor amount",
  property(renderings, ({ whole, sen, withFraction, idMarker, enMarker }, cx) => {
    const fraction = withFraction ? sen : 0;
    const tail = (mark: string) =>
      withFraction ? `${mark}${String(fraction).padStart(2, "0")}` : "";
    const id = `${idMarker}${grouped(whole, ".")}${tail(",")}`;
    const en = `${enMarker}${grouped(whole, ",")}${tail(".")}`;
    cx.collect(withFraction ? "fraction" : "whole");
    const expected = { amount: whole * 100 + fraction, currency: "IDR" };
    expect(parseMoney(id), id).toEqual(expected);
    expect(parseMoney(en), en).toEqual(expected);
  }),
);

const tokens = [
  "0",
  "1",
  "2",
  "5",
  "9",
  ".",
  ",",
  " ",
  "Rp",
  "IDR",
  "USD",
  "JPY",
  "ribu",
  "juta",
  "dua",
  "-",
  "x",
];
const noise = gen
  .array(gen.constantFrom(...tokens), { maxLength: 9 })
  .map((parts) => parts.join(""));

propTest(
  "money: a parsed minor amount is a non-negative safe integer in a three-letter currency",
  property(noise, (text, cx) => {
    const parsed = parseMoney(text, "IDR");
    cx.collect(parsed === null ? "rejected" : "parsed");
    if (parsed === null) return;
    expect(Number.isSafeInteger(parsed.amount), text).toBe(true);
    expect(parsed.amount, text).toBeGreaterThanOrEqual(0);
    expect(parsed.currency, text).toMatch(/^[A-Z]{3}$/);
  }).cover("parsed", 10),
);

propTest(
  "money: parseNumber returns a non-negative safe integer or nothing",
  property(noise, gen.constantFrom(0, 2), (text, decimals) => {
    const parsed = parseNumber(text, decimals);
    if (parsed === null) return;
    expect(Number.isSafeInteger(parsed), text).toBe(true);
    expect(parsed, text).toBeGreaterThanOrEqual(0);
  }),
);

propTest(
  "money: a count or an order number beside a marked amount never becomes the amount",
  property(
    rupiah,
    gen.int({ min: 1, max: 999 }),
    gen.constantFrom("Order", "Qty", "No", "x"),
    gen.constantFrom("Rp ", "IDR ", "Rp"),
    gen.bool(),
    (whole, count, label, mark, after) => {
      const figure = `${mark}${grouped(whole, ".")}`;
      const text = after ? `${figure} ${label} ${count}` : `${label} ${count} ${figure}`;
      const parsed = parseMoney(text);
      // With no grouping, a count between words and a spaced `Rp` could be either figure.
      if (parsed === null && whole < 1000) return;
      expect(parsed, text).toEqual({ amount: whole * 100, currency: "IDR" });
    },
  ),
);
