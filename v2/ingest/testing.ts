// Test support: invented mail that has already been read.
import type { ExtractedItem } from "../core/model.ts";
import type { Redacted } from "../core/services.ts";
import type { Extracted } from "./extract.ts";
import type { GmailSource } from "./plan.ts";
import { redactSender } from "./redact.ts";

export const wib = (local: string) => Date.parse(`${local}+07:00`);

/** The date and time a mail writes for an instant, in WIB. */
export function written(instant: number) {
  const iso = new Date(instant + 7 * 3_600_000).toISOString();
  return { dateText: iso.slice(0, 10), timeText: iso.slice(11, 19) };
}

export const mail = (messageId: string, from: string, receivedAt: number): GmailSource => ({
  kind: "gmail",
  mailbox: "kotak@contoh.test",
  messageId,
  from,
  subject: "Bukti transaksi",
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

/** What `extract` returns for a mail that prints every field, but for what `hidden` names. */
export function reading(
  items: ReadonlyArray<ExtractedItem>,
  hidden: ReadonlyArray<string> = [],
): Extracted {
  const printed = items.flatMap((entry) => [
    ...Object.entries(entry).flatMap(([field, value]) =>
      field.endsWith("Text") && typeof value === "string" ? [value] : [],
    ),
    ...entry.parties.map((party) => party.text),
    ...(entry.note?.split(" -> ") ?? []),
  ]);
  const text = printed.filter((line) => !hidden.includes(line)).join("\n");
  return {
    extraction: { model: "gemini@fiction", promptVersion: "test", extractedAt: 1, items },
    // `extract` puts hidden digits back, so grounding sees every field as the item has it.
    redacted: {
      text: text as Redacted,
      subject: "Bukti transaksi" as Redacted,
      sender: redactSender("x@contoh.test"),
    },
  };
}
