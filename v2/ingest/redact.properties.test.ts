import { gen, property, type Gen } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect } from "vitest";
import { redact, redactSender } from "./redact.ts";

const digits = (min: number, max: number) =>
  gen.stringOf(gen.constantFrom(..."0123456789"), { minLength: min, maxLength: max });

/** One number written with one separator throughout, in groups of one to six. */
const grouped = (value: string, sizes: ReadonlyArray<number>, separator: string) => {
  const groups: string[] = [];
  for (let at = 0, turn = 0; at < value.length; turn++) {
    const size = sizes[turn % sizes.length]!;
    groups.push(value.slice(at, at + size));
    at += size;
  }
  return groups.join(separator);
};

const separators = gen.constantFrom(
  "",
  " ",
  "  ",
  "-",
  " - ",
  "\u00a0",
  "/",
  "_",
  "\u2013",
  "\u2212",
);
const sizes = gen.array(gen.int({ min: 1, max: 6 }), { minLength: 1, maxLength: 4 });

type Sensitive = { kind: string; text: string };
const named = (kind: string, text: Gen<string>): Gen<Sensitive> =>
  text.map((value) => ({ kind, text: value }));

const account = named(
  "account",
  gen
    .tuple(digits(10, 19), sizes, separators)
    .map(([value, size, separator]) => grouped(value, size, separator)),
);

const card = named(
  "card",
  gen
    .tuple(
      digits(16, 16),
      gen.constantFrom([4, 4, 4, 4], [4, 6, 5, 1]),
      gen.constantFrom(" ", "-"),
    )
    .map(([value, size, separator]) => grouped(value, size, separator)),
);

const nik = named(
  "nik",
  gen
    .tuple(gen.constantFrom("", "NIK ", "NIK: ", "No. KTP: ", "nik "), digits(16, 16), separators)
    .map(([label, value, separator]) => label + grouped(value, [4], separator)),
);

const mobile = gen
  .tuple(
    gen.constantFrom("+62", "62", "0"),
    digits(2, 2),
    digits(3, 4),
    digits(3, 4),
    gen.constantFrom("", " ", "-", "."),
  )
  .map(([prefix, operator, first, second, separator]) =>
    [`${prefix}${separator === "." ? "." : ""}8${operator}`, first, second].join(separator),
  );

const landline = gen
  .tuple(
    gen.constantFrom("(021) ", "(0361) ", "021-", "+62 21 ", "+62 (21) "),
    digits(3, 4),
    digits(4, 4),
    gen.constantFrom(" ", "-"),
  )
  .map(([area, first, second, separator]) => area + first + separator + second);

const phone = named("phone", gen.oneOf(mobile, landline));

const letters = (min: number, max: number) =>
  gen.stringOf(gen.constantFrom(..."abcdefghijklmnopqrstuvwxyz"), {
    minLength: min,
    maxLength: max,
  });

const email = named(
  "email",
  gen
    .tuple(
      letters(3, 8),
      gen.constantFrom("", ".", "_", "+", "-", "%"),
      digits(0, 4),
      letters(2, 6),
      gen.constantFrom("com", "co.id", "test"),
    )
    .map(([first, mark, number, host, end]) => `zq${first}${mark}${number}@${host}.${end}`),
);

const dotted = named(
  "account",
  digits(12, 19).map((value) => grouped(value, [4], ".")),
);

/** Two numbers in a list with no space, as `0812…,0813…` and a card before its expiry. */
const listed = named(
  "list",
  gen.oneOf(
    gen.tuple(mobile, mobile).map(([one, two]) => `${one},${two}`),
    gen.tuple(digits(16, 16), digits(4, 4)).map(([card, tail]) => `${grouped(card, [4], " ")},${tail}`),
  ),
);

/** A bank or wallet name glued to the number. */
const prefixed = named(
  "prefixed",
  gen
    .tuple(
      gen.constantFrom("BCA", "GOPAY", "OVO", "Rek"),
      gen.constantFrom("-", "_", "/"),
      gen.oneOf(digits(10, 19), mobile),
    )
    .map(([name, joiner, value]) => name + joiner + value),
);

const quotedEmail = named(
  "email",
  gen
    .tuple(letters(3, 8), gen.constantFrom(".", " ", "+"), letters(2, 6))
    .map(([first, mark, last]) => `"zq${first}${mark}${last}"@contoh.test`),
);

/** A label on the line above its number. */
const nikBelow = named(
  "nik",
  gen
    .tuple(gen.constantFrom("NIK\n", "NIK :\n", "No. KTP |\n| "), digits(16, 16))
    .map(([label, value]) => label + value),
);

/** The one long bare run a code may shield: an account ending in six zeros leaks by the rule. */
const round = (text: string) => /^(?!628)[1-9]\d*0{6}$/.test(text);

/** `62.812.345.678` is a phone and 62 billion rupiah alike. Beside a marker it reads as money. */
const alsoMoney = (text: string) => /(?:^|,)62(?:\.\d{3})+(?:,|$)/.test(text);

const sensitive = gen.oneOf(
  account,
  dotted,
  card,
  nik,
  nikBelow,
  phone,
  listed,
  prefixed,
  email,
  quotedEmail,
);

const before = gen.constantFrom(
  "",
  "Rekening ",
  "No.Rek:",
  "Rek.",
  "ke ",
  "(",
  "| ",
  "VA : ",
  "Tujuan\n",
  "Tabungan IDR ",
  "IDPEL PLN | ",
  "Try ",
  "Currency | IDR | ",
  "Rp \u2212 ",
  "Saldo IDR: ",
  "TRY.",
);
const after = gen.constantFrom("", " an. BUDI", ")", ".", ",", " | ", "\nTerima kasih", " berhasil");

propTest(
  "redact: no account, card, NIK, phone or email survives beyond its last four digits",
  { maxRuns: 1000 },
  property(sensitive, before, after, (item, head, tail, cx) => {
    // `Rp` marks money only, so it keeps any figure. See the rule in redact.ts.
    cx.assume(!(head.startsWith("Rp") && /^[1-9]\d*$/.test(item.text)));
    cx.assume(!(/(?:IDR|PLN|TRY)\W*$/i.test(head) && round(item.text)));
    cx.assume(!(/(?:Rp|IDR|PLN|TRY)\W*$/i.test(head) && alsoMoney(item.text)));
    // `1000 0812 3456 7890` after a marker is an amount and then a phone, or one account.
    cx.assume(!(/(?:Rp|IDR|PLN|TRY)\W*$/i.test(head) && /^\d{1,6}[ -]+(?:08|628)/.test(item.text)));
    cx.collect(item.kind);
    const out = redact(head + item.text + tail);
    if (item.kind === "email") {
      expect(out, item.text).not.toContain(item.text.split("@")[0]);
      return;
    }
    // The context holds no digits, so every digit left came from the number.
    const left = out.replace(/\D/g, "");
    if (item.kind === "list") {
      // At most the last four of each of the two numbers.
      expect(left.length, `${item.text} → ${out}`).toBeLessThanOrEqual(8);
      return;
    }
    expect(left.length, `${item.text} → ${out}`).toBeLessThanOrEqual(4);
    expect(item.text.replace(/\D/g, "").endsWith(left), `${item.text} → ${out}`).toBe(true);
  })
    .cover("account", 8)
    .cover("card", 5)
    .cover("nik", 5)
    .cover("phone", 5)
    .cover("list", 5)
    .cover("prefixed", 5)
    .cover("email", 8),
);

const grouping = gen
  .tuple(
    gen.oneOf(
      gen.int({ min: 0, max: 999_999_999 }),
      gen.int({ min: 1000, max: 999_999 }).map((millions) => millions * 1_000_000),
    ),
    gen.constantFrom([".", ","] as const, [",", "."] as const, ["", "."] as const),
    gen.option(gen.int({ min: 0, max: 99 })),
  )
  .map(([whole, [thousands, point], cents]) => {
    const body = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, thousands);
    return cents === null ? body : `${body}${point}${String(cents).padStart(2, "0")}`;
  });

const amount = gen
  .tuple(
    gen.constantFrom(
      "Rp",
      "Rp ",
      "Rp.",
      "Rp. ",
      "rp",
      "IDR ",
      "IDR",
      "USD ",
      "SGD ",
      "KRW ",
      "Total: Rp ",
      "IDR: ",
      "Rp | ",
      "Rp \u2212",
      "IDR -",
    ),
    grouping,
  )
  .map(([marker, figure]) => marker + figure);

const suffixed = gen
  .tuple(grouping, gen.constantFrom(" IDR", "IDR", " USD"))
  .map(([figure, marker]) => figure + marker);

const date = gen
  .tuple(
    gen.int({ min: 1, max: 28 }),
    gen.int({ min: 1, max: 12 }),
    gen.int({ min: 2000, max: 2099 }),
    gen.int({ min: 0, max: 11 }),
  )
  .map(([day, month, year, style]) => {
    const two = (value: number) => String(value).padStart(2, "0");
    const short = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"][
      month - 1
    ]!;
    const long = [
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December",
    ][month - 1]!;
    return [
      `${two(day)} ${short} ${year}`,
      `${day} ${long} ${year}`,
      `${two(day)}-${short}-${year}`,
      `${two(day)}/${two(month)}/${year}`,
      `${two(day)}-${two(month)}-${year}`,
      `${two(day)}.${two(month)}.${year}`,
      `${year}-${two(month)}-${two(day)}`,
      `${long} ${day}, ${year}`,
      `${two(day)} ${short} ${two(year % 100)}`,
      `${two(day)} ${short} ${year} ${two(month)}:${two(day)}:${two(year % 60)}`,
      `${two(month)}-${two(day)}-${year} - ${two(month)}-${two(day)}-${year}`,
      `${two(month)}/${year} - ${two(month)}/${year}`,
    ][style]!;
  });

const code = gen
  .tuple(
    gen.constantFrom("A-", "INV/2026/10/", "INV/20251003/MPL/", "FT"),
    digits(1, 8),
    gen.constantFrom("X", "ABC", "K9"),
  )
  .map(([head, middle, tail]) => head + middle + tail);

const kept = gen.oneOf(
  named("amount", amount),
  named("amount", suffixed),
  named("date", date),
  named("code", code),
);

propTest(
  "redact: beside each other, amounts and dates survive and sensitive numbers do not",
  { maxRuns: 1000 },
  property(
    gen.array(gen.oneOf(kept, sensitive), { minLength: 1, maxLength: 5 }),
    gen.constantFrom(" ", "  ", "\n", " | ", " - ", ", "),
    (items, glue, cx) => {
      // A bare figure beside a spaced number reads as more of that number, to anyone.
      const bare = (item?: Sensitive) =>
        item?.kind === "amount" && /^\D*\d+(?: ?[A-Z]{3})?$/.test(item.text);
      const digits = (item?: Sensitive) => item !== undefined && !["amount", "date", "code"].includes(item.kind);
      cx.assume(
        items.every(
          (item) => item.kind === "amount" || (!round(item.text) && !alsoMoney(item.text)),
        ),
      );
      // And `62.800.000.000 IDR` is a sum and a dotted phone alike.
      cx.assume(!items.some((item) => /^62\.8.*[A-Z]$/.test(item.text)));
      // A bare sum starting 628 is masked on purpose. It is a phone number far more often.
      cx.assume(!items.some((item) => /(?<![\d.,])628\d{6,}(?![.,]?\d)/.test(item.text)));
      cx.assume(
        !/^(?: +| - )$/.test(glue) ||
          items.every((item, at) => !bare(item) || (!digits(items[at - 1]) && !digits(items[at + 1]))),
      );
      const out = redact(items.map((item) => item.text).join(glue));
      for (const [at, item] of items.entries()) {
        const amountOrDate = ["amount", "date", "code"].includes(item.kind);
        if (amountOrDate) expect(out, `${item.text} in ${out}`).toContain(item.text);
        else expect(out, `${item.text} in ${out}`).not.toContain(item.text);
        const next = items[at + 1];
        if (amountOrDate && next && !["amount", "date", "code"].includes(next.kind))
          cx.collect("kept beside sensitive");
      }
    },
  ).cover("kept beside sensitive", 20),
);

const soup = gen
  .array(
    gen.oneOf(
      digits(1, 12),
      gen.constantFrom(
        " ",
        "-",
        " - ",
        ".",
        ",",
        "/",
        ":",
        "+",
        "(",
        ")",
        "@",
        "_",
        "\n",
        "|",
        "*",
        "Rp",
        "IDR ",
        "NIK ",
        "Sep ",
        "Mar ",
        "a",
        "xyz",
        ".com",
        "62",
        "08",
        "2025",
        "[phone]",
        "000000",
        "081234567890",
        "BCA-",
        '"',
        "\u2212",
        "IDR",
      ),
    ),
    { maxLength: 14 },
  )
  .map((parts) => parts.join(""));

propTest(
  "redact: redacting twice changes nothing",
  { maxRuns: 2000 },
  property(soup, (text, cx) => {
    const once = redact(text);
    cx.collect(once === text ? "unchanged" : "masked");
    expect(redact(once), text).toBe(once);
    const sender = redactSender(text);
    expect(redactSender(sender), text).toBe(sender);
  }).cover("masked", 30),
);
