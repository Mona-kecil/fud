// Test support: invented mail that has already been read.
import { Effect } from "effect";
import type { ExtractedItem, Party } from "../core/model.ts";
import { Ai, type ExtractInput } from "../core/services.ts";
import { extract, type Extracted } from "./extract.ts";
import type { GmailSource } from "./plan.ts";

export const wib = (local: string) => Date.parse(`${local}+07:00`);

/** The date and time a mail writes for an instant, in WIB. */
export function written(instant: number) {
  const iso = new Date(instant + 7 * 3_600_000).toISOString();
  return { dateText: iso.slice(0, 10), timeText: iso.slice(11, 19) };
}

export const mail = (
  messageId: string,
  from: string,
  receivedAt: number,
  subject = "Bukti transaksi",
): GmailSource => ({
  kind: "gmail",
  mailbox: "kotak@contoh.test",
  messageId,
  from,
  subject,
  receivedAt,
});

/** `name` is the party paid, or paying. Null names nobody. */
export function item(
  over: Partial<ExtractedItem> & { readonly name?: string | null } = {},
): ExtractedItem {
  const { name = "Rekaan", ...fields } = over;
  const direction = fields.direction ?? "out";
  return {
    amountText: "IDR 25,000.00",
    feeText: null,
    totalText: null,
    statedIdrText: null,
    dateText: null,
    timeText: null,
    direction,
    parties: name === null ? [] : [{ text: name, role: direction === "out" ? "payee" : "payer" }],
    accountText: null,
    referenceText: null,
    bankTransfer: false,
    suggestedCategoryId: null,
    categorySure: false,
    itemText: null,
    note: null,
    ...fields,
  };
}

/** The lines a mail prints for what it says, but for the values in `left`. */
function printedMail(items: ReadonlyArray<ExtractedItem>, left: ReadonlyArray<string>): string {
  const lines = items.flatMap((entry) => [
    `Direction: ${entry.direction}`,
    ...Object.entries(entry).flatMap(([field, value]) =>
      (field.endsWith("Text") || field === "note") && typeof value === "string"
        ? value.split(" -> ").map((line) => `${field}: ${line}`)
        : [],
    ),
    ...entry.parties.map((party) => `${party.role}: ${party.text}`),
    ...(entry.bankTransfer ? ["bankTransfer: yes"] : []),
    ...(entry.suggestedCategoryId === null ? [] : [`category: ${entry.suggestedCategoryId}`]),
    ...(entry.categorySure ? ["categorySure: yes"] : []),
  ]);
  const printed = lines.filter((line) => !left.includes(line.slice(line.indexOf(": ") + 2)));
  return ["Bukti transaksi", ...printed].join("\n");
}

/** The items in such a mail, read off the prompt as the model gets it, tags and all. */
function readPrompt(text: string): ReadonlyArray<ExtractedItem> {
  const blocks = text.split("Direction: ").slice(1);
  return blocks.map((block) => {
    const [direction, ...lines] = block.trim().split("\n");
    const values = new Map<string, string[]>();
    for (const line of lines) {
      const at = line.indexOf(": ");
      const label = line.slice(0, at);
      values.set(label, [...(values.get(label) ?? []), line.slice(at + 2)]);
    }
    const one = (label: string) => values.get(label)?.[0] ?? null;
    return {
      amountText: one("amountText") ?? "",
      feeText: one("feeText"),
      totalText: one("totalText"),
      statedIdrText: one("statedIdrText"),
      dateText: one("dateText"),
      timeText: one("timeText"),
      direction: direction as ExtractedItem["direction"],
      parties: lines.flatMap((line) => {
        const found = /^(payer|payee|merchant|bank|other): (.*)$/.exec(line);
        return found ? [{ role: found[1] as Party["role"], text: found[2]! }] : [];
      }),
      accountText: one("accountText"),
      referenceText: one("referenceText"),
      bankTransfer: one("bankTransfer") !== null,
      suggestedCategoryId: one("category"),
      categorySure: one("categorySure") !== null,
      itemText: one("itemText"),
      note: values.get("note")?.join(" -> ") ?? null,
    };
  });
}

const reader = (input: ExtractInput) =>
  Effect.succeed({
    model: "gemini@fiction" as const,
    promptVersion: "test",
    extractedAt: 1,
    items: readPrompt(input.text),
  });

/**
 * What `extract` returns for a mail that prints these items, by way of its redaction. The mail
 * does not print the values in `invented`: the model made them up.
 */
export function reading(
  items: ReadonlyArray<ExtractedItem>,
  invented: ReadonlyArray<string> = [],
): Extracted {
  const email = {
    from: "x@contoh.test",
    subject: "Bukti transaksi",
    receivedAt: 0,
    text: printedMail(items, invented),
  };
  const read = Effect.runSync(
    extract(email, []).pipe(Effect.provideService(Ai, { extract: reader })),
  );
  const madeUp = (entry: ExtractedItem) =>
    Object.fromEntries(
      Object.entries(entry).filter(
        ([, value]) =>
          typeof value === "string" && value.split(" -> ").some((line) => invented.includes(line)),
      ),
    );
  return {
    ...read,
    extraction: {
      ...read.extraction,
      items: read.extraction.items.map((found, index) => ({ ...found, ...madeUp(items[index]!) })),
    },
  };
}
