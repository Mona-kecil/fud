import type { ExtractedItem } from "../core/model.ts";
import type { Redacted } from "../core/services.ts";

/*
 * The model gets a tag for each long number and each address, and code puts them back. So the
 * rules here may hide what turns out to be money or a date: the answer comes back exact.
 */

// Each pattern that starts with a run of characters looks behind first, so the engine tries it
// once per run and not once per character.
const localName = `(?:"[^"\\n]{0,64}"|(?<![\\w.%+-])[\\w.%+-]+)`;
const domain = "[\\w-]+(?:\\.[\\w-]+)+";
const address = new RegExp(`${localName}@${domain}`, "g");
const localPart = new RegExp(`${localName}@`, "g");
const senderDomain = new RegExp(`@${domain}`, "g");

/** Hyphens, the dashes mail programs swap in for them, and the minus sign. */
const dashes = "\\-\\u2012-\\u2015\\u2212";
// Spaces, marks and the characters that take no width. A new line parts two numbers.
const between = `(?:[^\\S\\n]|[${dashes}/_.,:()\\[\\]·•'’\\u00ad\\u200b-\\u200f\\u2060])`;
/** Ten or more of these digits are too long to show, however a bank groups them. */
const run = new RegExp(`\\d(?:${between}{0,5}\\d)*`, "g");
const longest = 9;

const months =
  "(?:jan|feb|mar|apr|may|mei|jun|jul|aug|agu|agt|sep|oct|okt|nov|nop|dec|des)[a-z]{0,6}";
const day = "(?:0?[1-9]|[12]\\d|3[01])";
const month = "(?:0?[1-9]|1[0-2])";
const year = "(?:19|20)\\d\\d";
const date =
  `(?:${year}[-/.]${month}[-/.]${day}|${day}[-/.]${month}[-/.]${year}|${month}[-/.]${day}[-/.]${year}|` +
  `${day}[ \\-.]?${months}\\.?[ \\-.,]{0,2}${year}|(?<![a-z])${months}\\.? ?${day}(?:st|nd|rd|th)?,? ?${year})`;
const period = `(?:${date}|${month}[-/]${year})`;
// Figures with other digits joined to them are part of a longer number.
const alone = (figure: string) => `(?<!\\d[-/._,]?)(?:${figure})(?![-/._]?\\d)`;

/** What anyone reads as a time, a date or a sum of money. No hidden number reaches into one. */
const plain = new RegExp(
  [
    "\\[@\\d+\\]",
    "(?<![\\d:])(?:[01]?\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d)?(?![\\d:])",
    "(?<![\\d.])(?:[01]?\\d|2[0-3])\\.[0-5]\\d(?= ?(?:wib|wita|wit)\\b)",
    alone(`${period} ?[${dashes}] ?${period}|${date}`),
    alone("[1-9]\\d{0,2}(?:(?:\\.\\d{3}){1,4},\\d\\d|(?:,\\d{3}){1,4}\\.\\d\\d)"),
  ].join("|"),
  "gi",
);

// Thousands with no decimals read as money only beside rupiah, the one currency that runs to
// billions. Other codes name things too, as in `IDPEL PLN`. No sum starts with a zero.
const grouped = /^[1-9]\d{0,2}(?:(?:\.\d{3}){1,3}(?:,\d\d)?|(?:,\d{3}){1,3}(?:\.\d\d)?)$/;
const rupiahBefore = /(?<![a-z])(?:rp|idr)[^\S\n]?[.:]?[^\S\n]{0,3}$/i;
const rupiahAfter = /^[^\S\n]{0,3}idr(?![a-z])/i;

const tag = /\[[#@]\d+\]/g;
const squash = (value: string) => value.replace(/\s+/g, " ").trim();
const blank = (found: string) => "\0".repeat(found.length);

type Hidden = { readonly name: string; readonly original: string };
type Part = { readonly text: Redacted; readonly hidden: ReadonlyArray<Hidden> };

/** One numbering for a whole email: the same digits, or the same address, take the same tag. */
function numbering() {
  const counts = { "#": 0, "@": 0 };
  const names = new Map<string, string>();
  const originals = new Map<string, string>();
  const nameOf = (kind: "#" | "@", key: string, original: string) => {
    let name = names.get(kind + key);
    if (name === undefined) {
      name = `[${kind}${++counts[kind]}]`;
      names.set(kind + key, name);
      originals.set(name, original);
    }
    return name;
  };
  return { nameOf, originals };
}

function hidePart(
  source: string,
  nameOf: ReturnType<typeof numbering>["nameOf"],
  isSender: boolean,
): Part {
  // A tag the email wrote itself must not stand for one of ours.
  let text = source.replace(/\[(?=[#@]\d)/g, "(");
  // A sender keeps its domain, which says which bank sent the mail.
  if (isSender) text = text.replace(localPart, "***@");
  const found: Array<Hidden & { at: number }> = [];
  let open = isSender
    ? text.replace(senderDomain, blank)
    : text.replace(address, (original, at: number) => {
        found.push({ at, original, name: nameOf("@", original, original) });
        return blank(original);
      });
  open = open.replace(plain, blank);
  for (const { 0: original, index: at } of open.matchAll(run)) {
    const digits = original.replace(/\D/g, "");
    if (digits.length <= longest) continue;
    const money =
      grouped.test(original) &&
      (rupiahBefore.test(text.slice(Math.max(0, at - 12), at)) ||
        rupiahAfter.test(text.slice(at + original.length, at + original.length + 8)));
    if (!money) found.push({ at, original, name: nameOf("#", digits, original) });
  }
  found.sort((a, b) => a.at - b.at);
  const out: string[] = [];
  let end = 0;
  for (const { at, original, name } of found) {
    out.push(text.slice(end, at), name);
    end = at + original.length;
  }
  out.push(text.slice(end));
  return { text: out.join("") as Redacted, hidden: found };
}

/** What a tag becomes where no amount, date or reference cites it. */
const masked = ({ name, original }: Hidden) =>
  name[1] === "@" ? "[email]" : `••••${original.replace(/\D/g, "").slice(-4)}`;

/**
 * An email with its long numbers and addresses tagged, and the way back. The originals stay
 * inside `reveal`: they leave only where a field that must be read cites them.
 */
export function hide(email: { from: string; subject: string; text: string }) {
  const { nameOf, originals } = numbering();
  const sender = hidePart(email.from, nameOf, true);
  const subject = hidePart(email.subject, nameOf, false);
  const text = hidePart(email.text, nameOf, false);
  const parts = [text, subject, sender].map((part) => ({ ...part, squashed: squash(part.text) }));

  const reveal = (items: ReadonlyArray<ExtractedItem>) => {
    const cited = new Set(
      items.flatMap((item) =>
        [
          item.amountText,
          item.feeText,
          item.totalText,
          item.statedIdrText,
          item.dateText,
          item.timeText,
          item.referenceText,
        ].flatMap((value) => value?.match(tag) ?? []),
      ),
    );
    const shown = (hidden: Hidden) =>
      cited.has(hidden.name) ? hidden.original : masked(hidden);

    // The same digits may be grouped two ways, so a field takes the spelling found where the
    // model copied it from.
    const restore = (value: string) => {
      if (!value.match(tag)) return value;
      const needle = squash(value);
      const from = parts.find((part) => part.squashed.includes(needle));
      let next = from?.squashed.slice(0, from.squashed.indexOf(needle)).match(tag)?.length ?? 0;
      return value.replace(tag, (name) => {
        const here = from?.hidden[next++];
        if (here?.name === name) return shown(here);
        const original = originals.get(name);
        return original === undefined ? name : shown({ name, original });
      });
    };
    const optional = (value: string | null) => (value === null ? null : restore(value));
    const whole = (part: Part) => {
      let next = 0;
      return part.text.replace(tag, () => shown(part.hidden[next++]!)) as Redacted;
    };

    return {
      items: items.map((item): ExtractedItem => ({
        ...item,
        amountText: restore(item.amountText),
        feeText: optional(item.feeText),
        totalText: optional(item.totalText),
        statedIdrText: optional(item.statedIdrText),
        dateText: optional(item.dateText),
        timeText: optional(item.timeText),
        accountText: optional(item.accountText),
        referenceText: optional(item.referenceText),
        itemText: optional(item.itemText),
        note: optional(item.note),
        parties: item.parties.map((party) => ({ ...party, text: restore(party.text) })),
      })),
      redacted: { sender: whole(sender), subject: whole(subject), text: whole(text) },
    };
  };

  return { sender: sender.text, subject: subject.text, text: text.text, reveal };
}

/** A label with no way back: a long number keeps its last four digits. */
export const redact = (text: string): Redacted =>
  hide({ from: "", subject: "", text }).reveal([]).redacted.text;
