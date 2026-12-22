import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { Effect } from "effect";
import { expect } from "vitest";
import { blank, category } from "../core/fixtures.ts";
import { ground } from "../core/ground.ts";
import type { ExtractedItem } from "../core/model.ts";
import { resolveItem } from "../core/resolve.ts";
import { Ai, type ExtractInput } from "../core/services.ts";
import { extract, type Email } from "./extract.ts";
import { geminiAi } from "./gemini.ts";
import { hide } from "./redact.ts";

const digits = (min: number, max: number) =>
  gen.stringOf(gen.constantFrom(..."0123456789"), { minLength: min, maxLength: max });

const joiners = gen.constantFrom(
  "",
  " ",
  "  ",
  "-",
  " - ",
  "\u00a0",
  "/",
  "_",
  ".",
  ",",
  ") ",
  " (",
  "\u2013",
  "\u2212",
  "·",
  "  -  ",
  "\u200b",
);

/** A number in groups of one to six, each pair of groups parted its own way. */
const grouped = gen
  .tuple(
    digits(10, 19),
    gen.array(gen.int({ min: 1, max: 6 }), { minLength: 1, maxLength: 4 }),
    gen.array(joiners, { minLength: 1, maxLength: 4 }),
  )
  .map(([value, sizes, between]) => {
    let out = "";
    for (let at = 0, turn = 0; at < value.length; turn++) {
      const size = sizes[turn % sizes.length]!;
      out += (turn ? between[turn % between.length]! : "") + value.slice(at, at + size);
      at += size;
    }
    return out;
  });

const mobile = gen
  .tuple(gen.constantFrom("+62", "62", "0"), digits(2, 2), digits(3, 4), digits(3, 4), joiners)
  .map(([prefix, operator, one, two, by]) => [`${prefix}8${operator}`, one, two].join(by));

const sensitive = gen.oneOf(
  grouped,
  mobile,
  gen.tuple(mobile, gen.constantFrom(",", "/"), mobile).map((parts) => parts.join("")),
  gen.tuple(digits(16, 16), gen.constantFrom(",", " "), digits(3, 4)).map((parts) => parts.join("")),
);

const before = gen.constantFrom(
  "",
  "Rekening ",
  "No.Rek:",
  "Tabungan IDR ",
  "IDPEL PLN | ",
  "Try ",
  "BCA-",
  "KARTU-",
  "BCA-VA-",
  "GOPAY",
  "Rp ",
  "(",
  "NIK\n",
  "Tujuan\n",
);
const after = gen.constantFrom("", " an. BUDI", ")", ".", ",", " | ", "\nTerima kasih", " berhasil");

/*
 * Shapes that are money or a date to any reader, so they stay by design: thousands with two
 * decimals, a full date, and a first figure that reads as the sum beside `Rp` or a code.
 */
const plainly = (head: string, number: string) => {
  const first = /^[1-9]\d{0,8}(?:[.,]\d)?(?![.,]?\d)/.exec(number)?.[0];
  const neighbour = first ? number.slice(first.length).replace(/\D/g, "") : "";
  return (
    /\d{1,3}(?:\.\d{3})+,\d\d(?!\d)|\d{1,3}(?:,\d{3})+\.\d\d(?!\d)/.test(number) ||
    /(?<!\d)(?:(?:19|20)\d\d([-/.])\d\d?\1\d\d?|\d\d?([-/.])\d\d?\2(?:19|20)\d\d)(?!\d)/.test(number) ||
    (head === "Rp " && /^[1-9]/.test(number)) ||
    (/(?:IDR|Try) $/.test(head) &&
      (/^[1-9]\d{0,2}(?:[.,]\d{3})+(?!\d)|^(?:[1-9]\d{0,8}|0)[.,]\d\d(?!\d)/.test(number) ||
        neighbour.length >= 10))
  );
};

/** The request body `extract` sends for this email. */
async function request(email: Email): Promise<string> {
  let body = "";
  const ai = geminiAi({
    apiKey: "key",
    fetch: async (_url, init) => {
      body = init.body as string;
      return new Response(
        JSON.stringify({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"items":[]}' }] } }] }),
      );
    },
  });
  await Effect.runPromise(
    extract(email, [category("food", "spending")]).pipe(Effect.provideService(Ai, ai)),
  );
  return body;
}

propTest(
  "redact: no ten digits of a sensitive number, nor any four in a row, reach the request",
  { maxRuns: 800 },
  property(sensitive, before, after, gen.constantFrom("text", "subject", "from"), async (number, head, tail, where, cx) => {
    cx.assume(!plainly(head, number));
    cx.collect(where);
    const email = (value: string): Email => ({
      from: where === "from" ? `Bank ${value} <kabar@bank.example>` : "Bank <kabar@bank.example>",
      subject: where === "subject" ? value : "Notifikasi",
      receivedAt: 0,
      text: where === "text" ? `${value}\nIDR 33,000.00` : "IDR 33,000.00",
    });
    const sent = await request(email(head + number + tail));
    const without = await request(email(`${head}X${tail}`));
    const secret = number.replace(/\D/g, "");
    const run = sent.replace(/(?<=\d)[^\p{L}\p{N}|]{1,3}(?=\d)/gu, "");
    for (let at = 0; at + 10 <= secret.length; at++) {
      const ten = secret.slice(at, at + 10);
      if (!without.includes(ten)) expect(run, `${head}${number} → ${sent}`).not.toContain(ten);
    }
    for (let at = 0; at + 4 <= secret.length; at++) {
      const four = secret.slice(at, at + 4);
      if (!without.includes(four)) expect(sent, `${head}${number} → ${four}`).not.toContain(four);
    }
  })
    .cover("text", 10)
    .cover("subject", 10)
    .cover("from", 10),
);

const sum = gen.oneOf(
  gen.int({ min: 1_000, max: 999_999_999 }).map((value) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ".")),
  gen.int({ min: 1, max: 999_999 }).map((value) => `${value}.25`),
);
const beside = gen.tuple(sum, gen.constantFrom("Rp ", "IDR ", "USD ", " IDR", " SGD")).map(
  ([figure, marker]) =>
    marker.startsWith(" ") ? { text: `${figure}${marker}`, after: true } : { text: `${marker}${figure}`, after: false },
);

propTest(
  "redact: a sum beside a long number keeps the sum, and citing it brings no digit back",
  { maxRuns: 500 },
  property(beside, mobile, async (money, number, cx) => {
    cx.collect(money.after ? "marker after" : "marker before");
    const body = money.after ? `${number} ${money.text}` : `${money.text} ${number}`;
    const { extraction, redacted } = await run(
      { from: "Bank", subject: "Bukti", receivedAt: 0, text: body },
      (input) => {
        const tagged = number.startsWith("+") ? "+[#1]" : "[#1]";
        expect(input.text, body).toBe(money.after ? `${tagged} ${money.text}` : `${money.text} ${tagged}`);
        return [{ ...blank, amountText: money.text }];
      },
    );
    expect(extraction.items[0]!.amountText).toBe(money.text);
    expect(redacted.text, body).not.toContain(number);
  }).cover("marker after", 20),
);

const thousands = (value: string, mark: string) => value.replace(/\B(?=(\d{3})+(?!\d))/g, mark);
const billions = gen.int({ min: 1_000_000_000, max: 99_999_999_999 }).map(String);

const hiddenAmount = gen.oneOf(
  gen.tuple(gen.constantFrom("IDR ", "IDR", "Rp", "Rp "), billions).map((parts) => parts.join("")),
  gen.tuple(billions, gen.constantFrom(".", ",")).map(([value, mark]) => `IDR ${thousands(value, mark)}`),
  gen.tuple(gen.int({ min: 1, max: 99_999 }), digits(6, 6)).map(([value, period]) => `IDR ${value} 2025${period}`),
);
const reference = gen.oneOf(
  digits(10, 20),
  gen.tuple(gen.constantFrom("ORDER-", "INV-", "FT", "TRX/"), digits(10, 18)).map((parts) => parts.join("")),
  gen.tuple(digits(4, 6), digits(4, 6), digits(4, 6)).map((parts) => parts.join("-")),
);
const written = gen.constantFrom(
  ["03 Sep 2025", "14:30"],
  ["2025-09-03", "08:09:10"],
  ["03/09/2025", "1:30 PM"],
  ["3 September 2025", "14.30 WIB"],
);

/** A model that copies the four values from the text it is given, tags and all. */
const copying = (seen: (input: ExtractInput) => ExtractedItem[]) => ({
  extract: (input: ExtractInput) =>
    Effect.succeed({
      model: "gemini@fake" as const,
      promptVersion: "p",
      extractedAt: 0,
      items: seen(input),
    }),
});
const cell = (text: string, label: string) => new RegExp(`^${label} \\| (.*)$`, "m").exec(text)![1]!;

const run = (email: Email, items: (input: ExtractInput) => ExtractedItem[]) =>
  Effect.runPromise(extract(email, []).pipe(Effect.provideService(Ai, copying(items))));

propTest(
  "redact: a hidden amount, date or reference comes back exact, and resolves as if never hidden",
  { maxRuns: 500 },
  property(hiddenAmount, reference, written, digits(10, 16), gen.bool(), async (amount, ref, [date, time], other, repeats, cx) => {
    const account = repeats ? ref.replace(/\D/g, "") : other;
    cx.collect(repeats ? "account repeats the reference" : "its own account");
    const body = [
      `Jumlah | ${amount}`,
      `Tanggal | ${date}`,
      `Waktu | ${time}`,
      `Referensi | ${ref}`,
      `Rekening | ${account}`,
    ].join("\n");
    const { extraction, redacted } = await run(
      { from: "Bank <a@bank.example>", subject: "Bukti", receivedAt: 0, text: body },
      (input) => {
        cx.collect(input.text.includes("Jumlah | ") && /\[#/.test(cell(input.text, "Jumlah")) ? "amount hidden" : "shown");
        return [
          {
            ...blank,
            amountText: cell(input.text, "Jumlah"),
            dateText: cell(input.text, "Tanggal"),
            timeText: cell(input.text, "Waktu"),
            referenceText: cell(input.text, "Referensi"),
            accountText: cell(input.text, "Rekening"),
            parties: [{ text: "Bank", role: "bank" }],
          },
        ];
      },
    );
    const read = extraction.items[0]!;
    expect(read, body).toMatchObject({ amountText: amount, dateText: date, timeText: time, referenceText: ref });
    expect(read.accountText, body).toBe(`••••${account.slice(-4)}`);
    const context = { ownerNames: [], receivedAt: 0, zone: "WIB" as const };
    const never = { ...blank, amountText: amount, dateText: date, timeText: time, referenceText: ref, parties: read.parties };
    expect(resolveItem({ ...read, accountText: null }, context), body).toEqual(resolveItem(never, context));
    expect(ground(read, "Bank", redacted), body).toEqual({ failed: [], passed: true });
  }).cover("amount hidden", 50),
);

propTest(
  "redact: a tag the model makes up fails grounding",
  property(
    gen.constantFrom("amountText", "dateText", "referenceText", "accountText"),
    gen.int({ min: 2, max: 999 }),
    gen.constantFrom("#", "@"),
    async (field, number, kind) => {
      const { extraction, redacted } = await run(
        { from: "Bank", subject: "Bukti", receivedAt: 0, text: "IDR 5.000 ke 1234567890 [#7] [@3]" },
        () => [{ ...blank, amountText: "IDR 5.000", [field]: `IDR [${kind}${number}]` }],
      );
      expect(ground(extraction.items[0]!, null, redacted).failed).toEqual([field]);
    },
  ),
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
        "•",
        "[#",
        "]",
        "[@1]",
        "Rp",
        "IDR ",
        "Sep ",
        "a",
        "xyz",
        ".com",
        "08",
        "2025",
        '"',
      ),
    ),
    { maxLength: 14 },
  )
  .map((parts) => parts.join(""));

propTest(
  "redact: citing every tag gives the text back, whatever it holds",
  { maxRuns: 3000 },
  property(soup, soup, (subject, text, cx) => {
    const hidden = hide({ from: "", subject, text });
    cx.collect(/\[[#@]\d/.test(hidden.text + hidden.subject) ? "hidden" : "plain");
    const { redacted } = hidden.reveal([{ ...blank, referenceText: `${hidden.subject}\n${hidden.text}` }]);
    cx.assume(!/@[\w-]+\./.test(subject + text));
    expect(redacted.subject, subject).toBe(subject);
    expect(redacted.text, text).toBe(text);
  }).cover("hidden", 20),
);
