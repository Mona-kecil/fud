import { expect, test } from "vitest";
import { compact, plural, standing } from "../app/standing";

const rp = (rupiah: number) => rupiah * 100;

test("missing usual has no comparison or Sign", () => {
  expect(standing(rp(200_000), null)).toEqual({ text: "No usual yet", level: null, gap: null });
});

test.each([
  [200_000, "Usually nothing by now"],
  [0, "Nothing yet"],
])("zero usual with Rp %i spending: %s", (amount, text) => {
  expect(standing(rp(amount), 0)).toEqual({ text, level: null, gap: null });
});

test.each([20_000, 100_000])("at-usual tolerance includes both edges for Rp %i usual", (usual) => {
  const tolerance = Math.max(usual * 0.03, 1_000);
  for (const gap of [-tolerance, tolerance]) {
    expect(standing(rp(usual + gap), rp(usual))).toEqual({
      text: "At usual",
      level: null,
      gap: rp(gap),
    });
    expect(standing(rp(usual + gap) + Math.sign(gap), rp(usual)).text).toContain(
      gap < 0 ? "under usual" : "above usual",
    );
  }
});

test("under usual names the gap without a Sign", () => {
  expect(standing(rp(300_000), rp(500_000))).toEqual({
    text: "Rp 200.000 under usual",
    level: null,
    gap: rp(-200_000),
  });
});

test.each([
  [550_000, 500_000, "above"],
  [750_000, 500_000, "far"],
  [549_999, 500_000, null],
  [600_000, 550_000, null],
  [40_000, 20_000, null],
  [10_750_000, 10_000_000, null],
  [600_000, 400_000, "above"],
  [1_250_000, 1_000_000, "above"],
  [1_500_000, 1_000_000, "far"],
])("Rp %i against Rp %i usual gets level %s", (amount, usual, level) => {
  expect(standing(rp(amount), rp(usual))).toEqual({
    text: `Rp ${(amount - usual).toLocaleString("id-ID")} above usual`,
    level,
    gap: rp(amount - usual),
  });
});

test.each([700_000, 300_000])("short text uses compact for Rp %i", (amount) => {
  const gap = amount - 500_000;
  expect(standing(rp(amount), rp(500_000), true)).toEqual({
    text: `${compact(rp(Math.abs(gap)))} ${gap > 0 ? "above" : "under"} usual`,
    level: gap > 0 ? "above" : null,
    gap: rp(gap),
  });
});

test.each([
  [0, "Rp 0"],
  [999, "Rp 999"],
  [1_000, "Rp 1 rb"],
  [12_500, "Rp 13 rb"],
  [999_000, "Rp 999 rb"],
  [1_000_000, "Rp 1 jt"],
  [1_234_567, "Rp 1,23 jt"],
  [12_345_678, "Rp 12,3 jt"],
  [-12_500, "−Rp 13 rb"],
  [-1_234_567, "−Rp 1,23 jt"],
  [-500, "−Rp 500"],
])("compact Rp %i becomes %s", (amount, text) => {
  expect(compact(rp(amount))).toBe(text);
});

test("plural uses the singular only for one", () => {
  expect(plural(0, "payment")).toBe("0 payments");
  expect(plural(1, "payment")).toBe("1 payment");
  expect(plural(2, "payment")).toBe("2 payments");
});
