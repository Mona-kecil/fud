import { ExtractedItem } from "./model.ts";
import { knownCurrencies } from "./money.ts";

const squash = (value: string) => value.replace(/\s+/g, " ").trim();

const codes = [...knownCurrencies].join("|");
const markerBefore = new RegExp(`(?<![a-z])(?:rp|${codes})$`, "i");
const markerAfter = new RegExp(`^(?:${codes})(?![a-z])`, "i");
const markedFigure = new RegExp(`^(?:rp\\.?|${codes}) ?\\d`, "i");

const clock = "\\d{1,2}[:.]\\d\\d(?:[:.]\\d\\d(?:[.,]\\d+)?)?";
const date =
  "(?:\\d{4}[-/.]\\d\\d?[-/.]\\d\\d?|\\d\\d?[-/.]\\d\\d?[-/.](?:\\d{4}|\\d\\d)|\\d\\d? [a-z]{3,9}\\.? \\d{4})";
const dateThen = new RegExp(`${date}$`, "i");
const thenDate = new RegExp(`^${date}(?!\\d)`, "i");
const clockThen = new RegExp(`(?<!\\d)${clock}$`);
const thenClock = /^\d{1,2}:\d\d(?!\d)/;

// A minus against a marker, or one that opens the text or a cell. `Total - Rp 5` separates.
const minusBefore = new RegExp(
  `(?:(?<![\\p{L}\\p{N}])|(?<=(?<![a-z])(?:rp|${codes})))[-\\u2012-\\u2015\\u2212]$|(?:^|[|(]) ?[-\\u2012-\\u2015\\u2212] ?$`,
  "iu",
);
const money = new RegExp(`^(?:(?:rp\\.?|${codes}) ?\\d|\\d{1,3}(?:[.,]\\d{3})+)`, "i");
const endsInClock = new RegExp(`(?<!\\d)${clock}$`);
const startsMeridiem = /^ ?[ap]\.? ?m(?!\p{L})/iu;

const isWord = (char = "") => /[\p{L}\p{M}\p{N}_]/u.test(char);
const isDigit = (char = "") => /\d/.test(char);
const isLetter = (char = "") => /\p{L}/u.test(char);

/** A date beside a clock time is two things, whatever mark sits between them. */
function partsDateFromTime(text: string, at: number): boolean {
  const [before, after] = [text.slice(Math.max(0, at - 24), at), text.slice(at + 1, at + 25)];
  return (
    (dateThen.test(before) && thenClock.test(after)) ||
    (clockThen.test(before) && thenDate.test(after))
  );
}

/** A mark that holds its neighbours together, as in `1.500`, `08:09`, `03-09` and `Fable-Fern`. */
function joins(text: string, at: number): boolean {
  const [left, mark = "", right] = [text[at - 1], text[at], text[at + 1]];
  if (".:".includes(mark)) return isDigit(left) && isDigit(right);
  if (mark !== "-" && mark !== "/" && mark !== ",") return false;
  if (isDigit(left) && isDigit(right)) return !partsDateFromTime(text, at);
  // `Total-Rp 5.000` labels an amount; `Fable-Fern` is one name.
  return mark === "-" && isLetter(left) && isLetter(right) && !markedFigure.test(text.slice(at + 1, at + 8));
}

/** Two words glued on paper: a marker and its figure, or the parts of `2026-10-18T05:01:00Z`. */
function glued(text: string, at: number): boolean {
  const [left, right] = [text[at - 1]!, text[at]!];
  const before = text.slice(Math.max(0, at - 16), at);
  if (isDigit(right))
    return markerBefore.test(before.slice(-4)) || /\d{4}-\d\d-\d\dT$/.test(before);
  if (!isDigit(left)) return false;
  if (right === "T") return /\d{4}-\d\d-\d\d$/.test(before) && isDigit(text[at + 1]);
  if (right === "Z") return /T\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(before) && !isWord(text[at + 1]);
  return markerAfter.test(text.slice(at, at + 4));
}

/** Whether a piece that starts or ends at `at` cuts a word or a number in two. */
function cuts(text: string, at: number): boolean {
  if (isWord(text[at - 1]) && isWord(text[at])) return !glued(text, at);
  return joins(text, at) || joins(text, at - 1);
}

/** Whether `needle` is in `text` as whole words and whole numbers, whitespace aside. */
export function appearsVerbatim(text: string, needle: string): boolean {
  const [whole, piece] = [squash(text), squash(needle)];
  if (piece === "") return false;
  for (let at = whole.indexOf(piece); at !== -1; at = whole.indexOf(piece, at + 1)) {
    const end = at + piece.length;
    if (cuts(whole, at) || cuts(whole, end)) continue;
    // A sum read without its minus, or a time without its PM, says something else.
    if (money.test(piece) && minusBefore.test(whole.slice(Math.max(0, at - 6), at))) continue;
    if (endsInClock.test(piece) && startsMeridiem.test(whole.slice(end, end + 6))) continue;
    return true;
  }
  return false;
}

type TextField = Extract<keyof ExtractedItem, `${string}Text`>;

export const groundedFields = (
  Object.keys(ExtractedItem.fields) as Array<keyof ExtractedItem>
).filter((name): name is TextField => name.endsWith("Text"));

export type Grounding = { failed: ReadonlyArray<TextField | "party">; passed: boolean };

export function ground(
  item: ExtractedItem,
  chosenParty: string | null,
  source: { text: string; subject?: string; sender?: string },
): Grounding {
  const parts = [source.text, source.subject, source.sender].filter((part) => part !== undefined);
  const found = (needle: string) => parts.some((part) => appearsVerbatim(part, needle));
  const failed: Array<TextField | "party"> = groundedFields.filter(
    (field) => item[field] !== null && !found(item[field]),
  );
  if (chosenParty !== null && !found(chosenParty)) failed.push("party");
  return { failed, passed: failed.length === 0 };
}
