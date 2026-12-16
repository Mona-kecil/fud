// @vitest-environment node
import { expect, test } from "vitest";
import { fontRuns } from "../worker/pdf-text";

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
