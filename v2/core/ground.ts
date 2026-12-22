import { ExtractedItem } from "./model.ts";
import { knownCurrencies } from "./money.ts";

const squash = (value: string) => value.replace(/\s+/g, " ").trim();

const codes = [...knownCurrencies].join("|");
const markerBefore = new RegExp(`(?<![a-z])(?:rp|${codes})$`, "i");
const markerAfter = new RegExp(`^(?:${codes})(?![a-z])`, "i");

const isWord = (char = "") => /[\p{L}\p{M}\p{N}_]/u.test(char);
const isDigit = (char = "") => /\d/.test(char);
const isLetter = (char = "") => /\p{L}/u.test(char);

/** A mark that holds its neighbours together, as in `1.500`, `08:09`, `03-09` and `Fable-Fern`. */
function joins(text: string, at: number): boolean {
  const [left, mark = "", right] = [text[at - 1], text[at], text[at + 1]];
  if (".,:".includes(mark)) return isDigit(left) && isDigit(right);
  if (mark !== "-" && mark !== "/") return false;
  return (isDigit(left) && isDigit(right)) || (isLetter(left) && isLetter(right));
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
  for (let at = whole.indexOf(piece); at !== -1; at = whole.indexOf(piece, at + 1))
    if (!cuts(whole, at) && !cuts(whole, at + piece.length)) return true;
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
