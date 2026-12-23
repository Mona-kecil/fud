import { ExtractedItem } from "./model.ts";
import { knownCurrencies, parseMoney } from "./money.ts";

const squash = (value: string) => value.replace(/\s+/g, " ").trim();

/** What may sit between two digits of one number: spaces, marks, characters of no width. */
export const digitGap =
  "(?:[^\\S\\n]|[\\-\\u2012-\\u2015\\u2212/_.,:()\\[\\]·•'’\\u00ad\\u200b-\\u200f\\u2060])";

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
const thenClock = /^\d{1,2}[:.]\d\d(?!\d)/;

// A minus against a marker, or one that opens the text, a cell or a value. `Total - Rp 5`
// separates.
const minusBefore = new RegExp(
  `(?:(?<![\\p{L}\\p{N}])|(?<=(?<![a-z])(?:rp|${codes})))[-\\u2012-\\u2015\\u2212]$|(?:^|[|(:=]) ?[-\\u2012-\\u2015\\u2212] ?$`,
  "iu",
);
const money = new RegExp(
  `^(?:(?:rp\\.?|${codes}) ?\\d|\\d[\\d.,]* ?(?:${codes})(?![a-z])|\\d{1,3}(?:[.,]\\d{3})+|\\d+[.,]\\d{1,3}(?!\\d))`,
  "i",
);
const marker = new RegExp(`(?<![a-z])(?:rp|${codes})(?![a-z])`, "i");
const endsInFigure = /\d$/;
const startsScale = /^ ?(?:ribu|juta|miliar|milyar|triliun|rb|jt)(?!\p{L})/iu;
const endsInClock = new RegExp(`(?<!\\d)${clock}$`);
const endsInTime = new RegExp(`(?<!\\d)${clock}(?: ?[ap]\\.? ?m\\.?)?$`, "i");
const startsMeridiem = /^ ?[ap]\.? ?m(?!\p{L})/iu;
// A negative offset has no space after its minus; `08:09 - 08:15` is a range.
const startsZone =
  /^ ?(?:\(?(?:WIB|WITA|WIT|UTC|GMT|Z)(?!\p{L})|\+(?:0?\d|1[0-4])(?::?\d\d)?(?![\d:])|-(?:0\d|1[0-4]):?[0-5]\d(?![\d:.]))/iu;

// A total by its label. `Subtotal` and `Total Biaya Rp` are totals of something else.
const totalLabel =
  "(?:(?<!sub[ -]?)total(?: (?:bayar|dibayar|pembayaran|payment|paid|amount|charged?|due|transaksi|transaction|tagihan|debit|belanja|transfer))*|" +
  "jumlah (?:pembayaran|dibayar(?:kan)?|yang dibayar|total)|amount (?:paid|charged))";
const printedTotal = new RegExp(
  `(?<!\\p{L})${totalLabel}(?: ?\\([^)]{0,20}\\))?[ :|=]{0,12}` +
    `((?:rp\\.?|${codes}) ?\\d[\\d.,]*|\\d{1,3}(?:[.,]\\d{3})+(?:[.,]\\d\\d?)?|\\d+[.,]\\d{2,3}(?!\\d)|\\d+ ?(?:${codes})(?![a-z]))`,
  "giu",
);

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

const literally = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where `piece` may sit in `whole`. A mask in it stands for a long number with that ending. */
function* places(whole: string, piece: string): Generator<readonly [number, number]> {
  const split = piece.split(/••••(\d{4})/);
  if (split.length === 1) {
    for (let at = whole.indexOf(piece); at !== -1; at = whole.indexOf(piece, at + 1))
      yield [at, at + piece.length];
    return;
  }
  const source = split.map((part, index) =>
    index % 2 === 0
      ? literally(part)
      : `(?:••••${part}|(?<!\\d)(?:\\d${digitGap}{0,5}){6,30}?${[...part].join(`${digitGap}{0,5}`)}(?!\\d))`,
  );
  const pattern = new RegExp(source.join(""), "g");
  for (let found = pattern.exec(whole); found; found = pattern.exec(whole)) {
    yield [found.index, found.index + found[0].length];
    pattern.lastIndex = found.index + 1;
  }
}

/** A sum read without its minus or its scale, or a time without AM, PM or zone, says else. */
function dropsMeaning(whole: string, piece: string, at: number, end: number): boolean {
  const [before, after] = [whole.slice(Math.max(0, at - 6), at), whole.slice(end, end + 10)];
  if (money.test(piece) && minusBefore.test(before)) return true;
  if (money.test(piece) && endsInFigure.test(piece) && startsScale.test(after)) return true;
  if (marker.test(piece) || !endsInTime.test(piece)) return false;
  return startsZone.test(after) || (endsInClock.test(piece) && startsMeridiem.test(after));
}

/** Whether `needle` is in `text` as whole words and whole numbers, whitespace aside. */
export function appearsVerbatim(text: string, needle: string): boolean {
  const [whole, piece] = [squash(text), squash(needle)];
  if (piece === "") return false;
  for (const [at, end] of places(whole, piece))
    if (!cuts(whole, at) && !cuts(whole, end) && !dropsMeaning(whole, piece, at, end)) return true;
  return false;
}

type TextField = Extract<keyof ExtractedItem, `${string}Text`>;

export const groundedFields = (
  Object.keys(ExtractedItem.fields) as Array<keyof ExtractedItem>
).filter((name): name is TextField => name.endsWith("Text"));

export type Grounding = { failed: ReadonlyArray<TextField | "party">; passed: boolean };

/**
 * Whether code would add the fee to the amount where the email prints another total. That sum
 * has no witness, so the Owner decides.
 */
function addsPastTotal(item: ExtractedItem, texts: ReadonlyArray<string>): boolean {
  if (item.feeText === null || item.totalText !== null) return false;
  const amount = parseMoney(item.amountText);
  const fee = amount && parseMoney(item.feeText, amount.currency);
  if (!amount || !fee || fee.currency !== amount.currency) return false;
  const totals = texts.flatMap((text) =>
    [...squash(text).matchAll(printedTotal)].map((found) => parseMoney(found[1]!, amount.currency)),
  );
  const sum = amount.amount + fee.amount;
  return (
    totals.length > 0 &&
    !totals.some((total) => total?.currency === amount.currency && total.amount === sum)
  );
}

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
  if (addsPastTotal(item, parts)) failed.push("totalText");
  if (chosenParty !== null && !found(chosenParty)) failed.push("party");
  return { failed, passed: failed.length === 0 };
}
