import { knownCurrencies } from "../core/money.ts";
import type { Redacted } from "../core/services.ts";

// Each pattern that starts with a run of characters looks behind first, so the engine tries it
// once per run and not once per character.
const email = /(?<![\w.%+-])[\w.%+-]+@[\w-]+(?:\.[\w-]+)+/g;
const localPart = /(?<![\w.%+-])[\w.%+-]+@/g;

const months =
  "jan(?:uari|uary)?|feb(?:ruari|ruary)?|mar(?:et|ch)?|apr(?:il)?|may|mei|jun[ei]?|jul[iy]?|" +
  "aug(?:ust)?|agu(?:stus)?|agt|sep(?:t(?:ember)?)?|o[ck]t(?:ober)?|no[vp](?:ember)?|de[cs](?:ember)?";
const day = "(?:0?[1-9]|[12]\\d|3[01])";
const month = "(?:0?[1-9]|1[0-2])";
const year = "(?:19|20)\\d\\d";
const numericDate = `(?:${year}[-/.]${month}[-/.]${day}|${day}[-/.]${month}[-/.](?:${year}|\\d\\d))`;

/** Amounts, dates and times. No mask reaches inside them. */
const kept = new RegExp(
  [
    // An amount never starts with a zero, so a marked phone number is still a phone number.
    `(?<![a-z])(?:rp|(?:${[...knownCurrencies].join("|")})(?![a-z]))(?:[^\\S\\n]|[.:|]){0,8}-?(?:[1-9]\\d*|0(?!\\d))(?:[.,]\\d+)*`,
    `(?<!\\d[-/.]?)${numericDate}(?![-/.]?\\d)`,
    // In `1 January 10, 2000` the 10 is a day, and the 1 belongs to whatever came before.
    `(?<![\\d.,])${day}[ \\-.]?(?:${months})(?![a-z])\\.?[ \\-.,]{0,2}(?:${year}|\\d\\d(?!,? ${year}(?![-/.]?\\d)))(?!\\d)`,
    `(?<![a-z])(?:${months})(?![a-z])\\.?[ -]?(?:${day}(?:st|nd|rd|th)?,? )?${year}(?!\\d)`,
    `(?<![\\d.:])\\d{1,2}:\\d\\d(?::\\d\\d)?(?![\\d:])`,
    `(?<![\\d.])(?:[01]?\\d|2[0-3])\\.[0-5]\\d\\.[0-5]\\d(?!\\d|\\.\\d)`,
  ].join("|"),
  "gi",
);

// Digits glued to letters, or joined to them by `-` or `_`, are a reference code and stay.
const notInsideCode = "(?<![a-zA-Z0-9_]|\\d[.,]|[a-zA-Z0-9_][-_])";
const separator = "(?:[^\\S\\n]?-[^\\S\\n]?|\\)[^\\S\\n]?|[^\\S\\n]\\(|[^\\S\\n]{1,3})";
const numberRun = new RegExp(
  `${notInsideCode}(?:` +
    // A phone number written with dots, which no other number here may use.
    `(?:\\+62|62|0)\\.?8\\d{1,2}(?:\\.\\d{2,5}){2,3}(?!\\d|\\.\\d)|` +
    `(?:\\+|\\()?\\d+(?:${separator}\\d+)*(?!\\d|[.,]\\d))`,
  "g",
);

/** Shorter runs are too short to be an Indonesian account, card, NIK or phone number. */
const longest = { harmless: 9, phone: 14 };

function maskRun(run: string, at: number, text: string): string {
  const digits = run.replace(/\D/g, "");
  if (digits.length <= longest.harmless) return run;
  const phone =
    digits.length <= longest.phone &&
    (/^(?:62|0)8/.test(digits) || run.startsWith("+62") || run.startsWith("(0"));
  if (phone) return "[phone]";
  if (digits.length === 16 && /\b(?:NIK|KTP)\b[^0-9\n]{0,15}$/i.test(text.slice(0, at).slice(-20)))
    return "[nik]";
  let masked = digits.length - 4;
  return run.replace(/\d/g, (digit) => (masked-- > 0 ? "*" : digit));
}

function maskNumbers(text: string): string {
  const parts: string[] = [];
  let at = 0;
  for (const match of text.matchAll(kept)) {
    parts.push(text.slice(at, match.index).replace(numberRun, maskRun), match[0]);
    at = match.index + match[0].length;
  }
  parts.push(text.slice(at).replace(numberRun, maskRun));
  return parts.join("");
}

export const redact = (text: string): Redacted =>
  maskNumbers(text.replace(email, "[email]")) as Redacted;

/** A From header. The domain stays: it says which bank sent the mail. */
export const redactSender = (from: string): Redacted =>
  maskNumbers(from.replace(localPart, "***@")) as Redacted;
