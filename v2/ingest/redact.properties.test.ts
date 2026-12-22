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

const separators = gen.constantFrom("", " ", "  ", "-", " - ", "\u00a0");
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

const sensitive = gen.oneOf(account, card, nik, phone, email);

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
);
const after = gen.constantFrom("", " an. BUDI", ")", ".", ",", " | ", "\nTerima kasih", " berhasil");

propTest(
  "redact: no account, card, NIK, phone or email survives beyond its last four digits",
  { maxRuns: 1000 },
  property(sensitive, before, after, (item, head, tail, cx) => {
    cx.collect(item.kind);
    const out = redact(head + item.text + tail);
    if (item.kind === "email") {
      expect(out, item.text).not.toContain(item.text.split("@")[0]);
      return;
    }
    // The context holds no digits, so every digit left came from the number.
    const left = out.replace(/\D/g, "");
    expect(left.length, `${item.text} → ${out}`).toBeLessThanOrEqual(4);
    expect(item.text.replace(/\D/g, "").endsWith(left), `${item.text} → ${out}`).toBe(true);
  })
    .cover("account", 10)
    .cover("card", 10)
    .cover("nik", 10)
    .cover("phone", 10)
    .cover("email", 10),
);

const grouping = gen
  .tuple(
    gen.int({ min: 0, max: 999_999_999_999 }),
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
    ),
    grouping,
  )
  .map(([marker, figure]) => marker + figure);

const date = gen
  .tuple(
    gen.int({ min: 1, max: 28 }),
    gen.int({ min: 1, max: 12 }),
    gen.int({ min: 2000, max: 2099 }),
    gen.int({ min: 0, max: 9 }),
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
    ][style]!;
  });

const kept = gen.oneOf(named("amount", amount), named("date", date));

propTest(
  "redact: beside each other, amounts and dates survive and sensitive numbers do not",
  { maxRuns: 1000 },
  property(
    gen.array(gen.oneOf(kept, sensitive), { minLength: 1, maxLength: 5 }),
    gen.constantFrom(" ", "  ", "\n", " | ", " - ", ", "),
    (items, glue, cx) => {
      const out = redact(items.map((item) => item.text).join(glue));
      for (const [at, item] of items.entries()) {
        const amountOrDate = item.kind === "amount" || item.kind === "date";
        if (amountOrDate) expect(out, `${item.text} in ${out}`).toContain(item.text);
        else expect(out, `${item.text} in ${out}`).not.toContain(item.text);
        const next = items[at + 1];
        if (amountOrDate && next && !["amount", "date"].includes(next.kind))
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
