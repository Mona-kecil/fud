import { knownCurrencies } from "../core/money.ts";
import type { Redacted } from "../core/services.ts";

// Each pattern that starts with a run of characters looks behind first, so the engine tries it
// once per run and not once per character.
const localName = `(?:"[^"\\n]{0,64}"|(?<![\\w.%+-])[\\w.%+-]+)`;
const email = new RegExp(`${localName}@[\\w-]+(?:\\.[\\w-]+)+`, "g");
const localPart = new RegExp(`${localName}@`, "g");

const months =
  "jan(?:uari|uary)?|feb(?:ruari|ruary)?|mar(?:et|ch)?|apr(?:il)?|may|mei|jun[ei]?|jul[iy]?|" +
  "aug(?:ust)?|agu(?:stus)?|agt|sep(?:t(?:ember)?)?|o[ck]t(?:ober)?|no[vp](?:ember)?|de[cs](?:ember)?";
const day = "(?:0?[1-9]|[12]\\d|3[01])";
const month = "(?:0?[1-9]|1[0-2])";
const year = "(?:19|20)\\d\\d";
const numericDate =
  `(?:${year}[-/.]${month}[-/.]${day}|${day}[-/.]${month}[-/.](?:${year}|\\d\\d)|` +
  `${month}[-/.]${day}[-/.](?:${year}|\\d\\d)|${month}[-/]${year}|${year}[-/]${month})`;

/** Hyphens, the dashes mail programs swap in for them, and the minus sign. */
const dashes = "\\-\\u2012-\\u2015\\u2212";
const joiner = `[${dashes}_/]`;

/*
 * What a three-letter code may shield. A code labels accounts and columns too (`Tabungan IDR`,
 * `IDPEL PLN`, `Try`), so a long bare run after one is masked, unless it is a round million.
 * A masked amount does not parse, so its email shows as unrecorded and never as a wrong sum.
 * `Rp` marks money only. A bare figure with more short groups behind it starts a grouped number.
 */
const codes = [...knownCurrencies].join("|");
const gap = `(?:[^\\S\\n]|[.:|]){0,8}[${dashes}]?`;
// Thousands in threes with up to two decimals, or a plain number with decimals.
const marked = "(?:[1-9]\\d{0,2}(?:[.,]\\d{3})+(?:[.,]\\d{1,2})?|(?:[1-9]\\d*|0)[.,]\\d{1,2})(?!\\d|\\.\\d)";
const mobileNext = "(?:08|628)(?:[ .-]?\\d){8}";
// A figure ends here: no digit and no dot group goes on.
const ends = "(?!\\d|\\.\\d)";
const alone = `${ends}(?!(?:[^\\S\\n]|${joiner}){1,3}(?!${mobileNext})\\d{1,6}(?!\\d))`;
// The day of `10/01/2026` or `10 Jan 2026` is no amount.
const notADate = `(?!${numericDate}(?![-/.]?\\d)|${day}[ \\-.]?(?:${months})(?![a-z]))`;
const short = `(?:[1-9]\\d{0,5}|0)${alone}`;
const rupiahFigure = `${notADate}(?:${marked}|[1-9]\\d{6,}${ends}|${short})`;
const codeFigure = `${notADate}(?:${marked}|(?:[1-9]\\d{6,8}|(?!628)[1-9]\\d{3,}0{6})${ends}|${short})`;

/** Amounts, dates and times. No mask reaches inside them. */
const kept = new RegExp(
  [
    // An amount never starts with a zero, so a marked phone number is still a phone number.
    `(?<![a-z])rp${gap}${rupiahFigure}`,
    `(?<![a-z])(?:${codes})(?![a-z])${gap}${codeFigure}`,
    `(?<![\\d.,])(?!628)[1-9]\\d{3,}0{6}(?=[^\\S\\n]?(?:${codes})(?![a-z]))`,
    `(?<!\\d(?:${joiner}|\\.)?)${numericDate}(?!(?:${joiner}|\\.)?\\d)`,
    // In `1 January 10, 2000` the 10 is a day, and the 1 belongs to whatever came before.
    `(?<![\\d.,])${day}[ \\-.]?(?:${months})(?![a-z])\\.?[ \\-.,]{0,2}(?:${year}|\\d\\d(?!,? ${year}(?![-/.]?\\d)))(?!\\d)`,
    `(?<![a-z])(?:${months})(?![a-z])\\.?[ -]?(?:${day}(?:st|nd|rd|th)?,? )?${year}(?!\\d)`,
    `(?<![\\d.:])\\d{1,2}:\\d\\d(?::\\d\\d)?(?![\\d:])`,
    `(?<![\\d.])(?:[01]?\\d|2[0-3])\\.[0-5]\\d\\.[0-5]\\d(?!\\d|\\.\\d)`,
  ].join("|"),
  "gi",
);

const separator = `(?:[^\\S\\n]?${joiner}[^\\S\\n]?|\\)[^\\S\\n]?|[^\\S\\n]\\(|[^\\S\\n]{1,3})`;
// A mark before one to three digits is a thousands or decimal mark. Before four or more it
// parts two numbers, as in a list of phone numbers or a card and its expiry.
const fraction = "\\d{1,3}(?![\\d/])";
const spaced = `(?:[^\\S\\n]{1,3}|[^\\S\\n]?${joiner}[^\\S\\n]|[^\\S\\n]${joiner})`;
const groups = `(?:(?!${spaced}\\d+(?:\\.\\d+){2})${separator}\\d+)*`;
const numberRun = new RegExp(
  [
    // `BCA-1234567890`: one word, then a run too long to be a serial. A code with more parts
    // before its digits, such as `INV/20251003/MPL/3456789012`, stays.
    `(?=\\d{10,19}(?![a-z0-9_]|[-_/][a-z]))(?<=(?<![\\w/\\]-])[a-z]+[-_/])\\d+${groups}(?!\\d|[.,]${fraction})`,
    // A phone number after a word.
    `(?<=[a-z]\\d{0,3}[-_/])(?:\\+?62|0)\\.?8\\d(?:(?:[-_.]| (?=\\d{3}))?\\d){7,11}${groups}(?!\\d|[.,]${fraction})`,
    // Digits glued to letters, or joined to them, are a reference code and stay.
    `(?<![a-z0-9_])(?<![a-z0-9_][-_/])(?!(?<=\\d[.,])(?!(?:62|0)\\.8)${fraction})(?:` +
      [
        // A card, whatever follows it.
        `\\d{4}([ -])\\d{4}\\1\\d{4}\\1\\d{4}(?!(?:${separator}|\\.)?\\d)`,
        // A phone number written with dots.
        "\\(?(?:\\+62|62|0)\\.?8\\d{1,2}(?:\\.\\d{2,5}){2,3}(?!\\d|\\.\\d)",
        // Dot groups that are not thousands, as some banks print an account.
        `(?:\\+|\\()?(?!\\d{1,3}(?:\\.\\d{3})+(?!\\.?\\d))\\d+(?:\\.\\d+){2,}(?:${separator}\\d+(?![.,]?\\d))*`,
        `(?:\\+|\\()?\\d+${groups}(?!\\d|[.,]${fraction}(?!\\.8\\d\\d))`,
      ].join("|") +
      ")",
  ].join("|"),
  "gi",
);

/** Shorter runs are too short to be an Indonesian account, card, NIK or phone number. */
const longest = { harmless: 9, phone: 14 };

function maskRun(run: string, ...rest: unknown[]): string {
  const [at, text] = rest.slice(-2) as [number, string];
  const digits = run.replace(/\D/g, "");
  if (digits.length <= longest.harmless) return run;
  const phone =
    digits.length <= longest.phone &&
    (/^(?:62|0)8/.test(digits) || run.startsWith("+62") || run.startsWith("(0"));
  if (phone) return "[phone]";
  // The label may sit in the cell or on the line above.
  if (digits.length === 16 && /\b(?:NIK|KTP)\b\D{0,15}$/i.test(text.slice(Math.max(0, at - 20), at)))
    return "[nik]";
  let masked = digits.length - 4;
  return run.replace(/\d/g, (digit) => (masked-- > 0 ? "*" : digit));
}

function maskOnce(text: string): string {
  const parts: string[] = [];
  let at = 0;
  for (const match of text.matchAll(kept)) {
    parts.push(text.slice(at, match.index).replace(numberRun, maskRun), match[0]);
    at = match.index + match[0].length;
  }
  parts.push(text.slice(at).replace(numberRun, maskRun));
  return parts.join("");
}

// A mask can part two numbers that one run had joined, so what it uncovers gets a second look.
function maskNumbers(text: string): string {
  const once = maskOnce(text);
  return once === text ? once : maskOnce(once);
}

export const redact = (text: string): Redacted =>
  maskNumbers(text.replace(email, "[email]")) as Redacted;

/** A From header. The domain stays: it says which bank sent the mail. */
export const redactSender = (from: string): Redacted =>
  maskNumbers(from.replace(localPart, "***@")) as Redacted;
