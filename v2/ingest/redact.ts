import { appearsVerbatim, digitGap } from "../core/ground.ts";
import type { ExtractedItem } from "../core/model.ts";
import { knownCurrencies } from "../core/money.ts";
import type { Redacted } from "../core/services.ts";

/*
 * The model gets a tag for each long number and each address. Code puts digits back only where
 * an amount, a date or a reference is read, so the rules here may hide what turns out to be
 * money or a date.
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
// A new line parts two numbers. Ten or more digits are too long to show.
const run = new RegExp(`\\d(?:${digitGap}{0,5}\\d)*`, "g");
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
    // A short tag the email wrote itself.
    "⟦[#@]\\d{1,9}\\]",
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

// A sum stands beside its marker. `Rp` names money alone; a code also names accounts and columns.
const codes = [...knownCurrencies].join("|");
const markerBefore = new RegExp(`(?<![a-z])(?:(rp)|${codes})[^\\S\\n]?[.:]?[^\\S\\n]{0,3}$`, "i");
const codeAfter = new RegExp(`^[^\\S\\n]{0,3}(?:${codes})(?![a-z])`, "i");
const figure =
  "(?:\\d{1,3}(?:\\.\\d{3})+(?:,\\d\\d?)?|\\d{1,3}(?:,\\d{3})+(?:\\.\\d\\d?)?|\\d+(?:[.,]\\d\\d?)?)";
const leading = new RegExp(`^${figure}(?![.,]?\\d)`);
const trailing = new RegExp(`(?<!\\d[.,]?)${figure}$`);

const digitsIn = (value: string) => value.replace(/\D/g, "");

/** Whether the figure beside a marker is a sum of its own, and not a piece of the number. */
function isSum(sum: string, rest: string, rupiah: boolean): boolean {
  // A sum opens with no zero, unless it is nothing: `0` or `0.00`.
  const zero = sum[0] === "0" && !/^0[.,]\d\d$/.test(sum);
  if (zero && sum !== "0") return false;
  if (digitsIn(rest).length > longest) return true;
  // Else it is short, and follows `Rp` or has grouped thousands or two decimals.
  return !zero && digitsIn(sum).length <= longest && (rupiah || /[.,]\d\d/.test(sum));
}

/** A run of digits, parted where a sum beside its marker ends it. */
function parted(text: string, at: number, value: string): Array<readonly [number, string]> {
  const parts: Array<readonly [number, string]> = [];
  const end = at + value.length;
  let rest = value;
  const marker = markerBefore.exec(text.slice(Math.max(0, at - 12), at));
  const head = marker ? leading.exec(rest)?.[0] : undefined;
  if (head && isSum(head, rest.slice(head.length), marker![1] !== undefined)) {
    parts.push([at, head]);
    rest = rest.slice(head.length).replace(/^\D+/, "");
  }
  const tail = codeAfter.test(text.slice(end, end + 8)) ? trailing.exec(rest)?.[0] : undefined;
  if (tail && isSum(tail, rest.slice(0, -tail.length), false)) {
    parts.push([end - rest.length, rest.slice(0, -tail.length).replace(/\D+$/, "")]);
    parts.push([end - tail.length, tail]);
  } else parts.push([end - rest.length, rest]);
  return parts;
}

const tag = /\[[#@]\d+\]/g;
/** A `[#` the email wrote itself reads as this until the answer is back. */
const written = (value: string) => value.replace(/⟦(?=[#@])/g, "[");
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
  let text = source.replace(/\[(?=[#@]\d)/g, "⟦");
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
  for (const match of open.matchAll(run)) {
    for (const [at, original] of parted(text, match.index, match[0])) {
      const digits = digitsIn(original);
      if (digits.length <= longest) continue;
      const money =
        grouped.test(original) &&
        (rupiahBefore.test(text.slice(Math.max(0, at - 12), at)) ||
          rupiahAfter.test(text.slice(at + original.length, at + original.length + 8)));
      if (!money) found.push({ at, original, name: nameOf("#", digits, original) });
    }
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

/** What a tag stands for. A number shows whole only where asked, and an address never does. */
const shown = ({ name, original }: Hidden, whole: boolean) => {
  if (name[1] === "@") return "[email]";
  return whole ? original : `••••${digitsIn(original).slice(-4)}`;
};

/** Enough spellings of one number to find the one the email prints where a field was copied. */
const spellings = 8;

/**
 * An email with its long numbers and addresses tagged, and the way back. The originals stay
 * inside `reveal`: digits leave only where a field that must be read cites them.
 */
export function hide(email: { from: string; subject: string; text: string }) {
  const { nameOf, originals } = numbering();
  const sender = hidePart(email.from, nameOf, true);
  const subject = hidePart(email.subject, nameOf, false);
  const text = hidePart(email.text, nameOf, false);
  const searched = [text, subject, sender].map((part) => {
    const squashed = squash(part.text);
    return { ...part, squashed, tagsAt: [...squashed.matchAll(tag)].map((found) => found.index) };
  });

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
    const filled = (part: Part) => {
      let next = 0;
      return written(
        part.text.replace(tag, () => {
          const hidden = part.hidden[next++]!;
          return shown(hidden, cited.has(hidden.name));
        }),
      ) as Redacted;
    };
    const redacted = { sender: filled(sender), subject: filled(subject), text: filled(text) };

    // The same digits may be grouped two ways. Of the spellings found where the field may have
    // been copied from, it takes one the email, as returned, prints whole.
    const restore = (value: string, whole: boolean) => {
      if (!value.match(tag)) return written(value);
      const fill = (hidden: ReadonlyArray<Hidden>, from: number) => {
        let next = from;
        return written(
          value.replace(tag, (name) => {
            const here = hidden[next++];
            if (here?.name === name) return shown(here, whole);
            const original = originals.get(name);
            return original === undefined ? name : shown({ name, original }, whole);
          }),
        );
      };
      const needle = squash(value);
      const found = new Set<string>();
      for (const { squashed, tagsAt, hidden } of searched) {
        let before = 0;
        for (
          let at = squashed.indexOf(needle);
          at !== -1 && found.size < spellings;
          at = squashed.indexOf(needle, at + 1)
        ) {
          while (before < tagsAt.length && tagsAt[before]! < at) before++;
          found.add(fill(hidden, before));
        }
      }
      const [first = fill([], 0), ...others] = found;
      if (!others.length) return first;
      const grounds = (spelled: string) =>
        Object.values(redacted).some((part) => appearsVerbatim(part, spelled));
      return [first, ...others].find(grounds) ?? first;
    };
    // Items repeat their fields, and one search reads the whole email.
    const done = new Map<string, string>();
    const restored = (value: string, whole: boolean) => {
      const key = `${Number(whole)}${value}`;
      const known = done.get(key) ?? restore(value, whole);
      done.set(key, known);
      return known;
    };
    const exact = (value: string | null) => (value === null ? null : restored(value, true));
    const masked = (value: string | null) => (value === null ? null : restored(value, false));

    return {
      items: items.map((item): ExtractedItem => ({
        ...item,
        amountText: restored(item.amountText, true),
        feeText: exact(item.feeText),
        totalText: exact(item.totalText),
        statedIdrText: exact(item.statedIdrText),
        dateText: exact(item.dateText),
        timeText: exact(item.timeText),
        referenceText: exact(item.referenceText),
        accountText: masked(item.accountText),
        itemText: masked(item.itemText),
        note: masked(item.note),
        parties: item.parties.map((party) => ({ ...party, text: restored(party.text, false) })),
      })),
      redacted,
    };
  };

  return { sender: sender.text, subject: subject.text, text: text.text, reveal };
}

/** A label with no way back: a long number keeps its last four digits. */
export const redact = (text: string): Redacted =>
  hide({ from: "", subject: "", text }).reveal([]).redacted.text;
