// @vitest-environment node
import { expect, test } from "vitest";
import { fontRuns, truncateMiddle } from "../worker/pdf-text";

// Stand-ins for two character sets: the main font stops at Latin-1, the fallback adds Ā and Cyrillic.
const hasMain = (code: number) => code <= 0xff;
const hasFallback = (code: number) =>
  code <= 0xff || code === 0x100 || (code >= 0x400 && code <= 0x4ff);

test("a Latin string is one run in the main font", () => {
  expect(fontRuns("Café Ñ 12.500", hasMain, hasFallback)).toEqual([
    { face: "main", text: "Café Ñ 12.500" },
  ]);
});

test("a character only the fallback has moves into its own run", () => {
  expect(fontRuns("Ab Āb Ж", hasMain, hasFallback)).toEqual([
    { face: "main", text: "Ab " },
    { face: "fallback", text: "Ā" },
    { face: "main", text: "b " },
    { face: "fallback", text: "Ж" },
  ]);
});

test("a character neither font has prints as ? in the main font", () => {
  expect(fontRuns("東京 Kopi 🍵", hasMain, hasFallback)).toEqual([
    { face: "main", text: "?? Kopi ?" },
  ]);
});

test("an astral character counts as one character", () => {
  expect(fontRuns("🍵🍵", hasMain, hasFallback)).toEqual([{ face: "main", text: "??" }]);
});

test("empty text has no runs", () => {
  expect(fontRuns("", hasMain, hasFallback)).toEqual([]);
});

const within = (width: number) => (candidate: string) => [...candidate].length <= width;

test("text that fits stays whole", () => {
  expect(truncateMiddle("Kopi Kenangan", within(13))).toBe("Kopi Kenangan");
});

test("an address keeps its head and tail around three dots", () => {
  expect(truncateMiddle("0x123456789abcdef6789", within(12))).toBe("0x123...6789");
});

test("the head takes the extra character when the kept count is odd", () => {
  expect(truncateMiddle("abcdefghijkl", within(9))).toBe("abc...jkl");
  expect(truncateMiddle("abcdefghijkl", within(10))).toBe("abcd...jkl");
});

test("a surrogate pair never splits", () => {
  const cut = truncateMiddle("🍵🍵🍵🍵🍵🍵🍵🍵", within(7));
  expect(cut).toBe("🍵🍵...🍵🍵");
  expect(cut).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
});

test("a width that holds only the dots returns the dots", () => {
  expect(truncateMiddle("Warung Bu Siti", within(3))).toBe("...");
  expect(truncateMiddle("Warung Bu Siti", within(2))).toBe("...");
});

test("the cut keeps as many characters as fit by measured width", () => {
  // "i" is narrow, everything else twice as wide.
  const width = (candidate: string) =>
    [...candidate].reduce((sum, char) => sum + (char === "i" ? 1 : 2), 0);
  expect(truncateMiddle("iiiiiiiiiiWWWWWWWWWW", (candidate) => width(candidate) <= 20)).toBe(
    "iiiii...WWWW",
  );
});
