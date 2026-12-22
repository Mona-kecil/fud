import { describe, expect, test } from "vitest";
import { blank } from "../core/fixtures.ts";
import { appearsVerbatim, ground } from "../core/ground.ts";
import type { ExtractedItem } from "../core/model.ts";
import { parseMoney } from "../core/money.ts";
import { hide, redact } from "./redact.ts";

const read = (text: string) => hide({ from: "", subject: "", text });
/** What the model is sent. */
const shown = (text: string) => read(text).text;
const item = (over: Partial<ExtractedItem>): ExtractedItem => ({ ...blank, ...over });
/** The text again, with every tag cited by a reference. */
const back = (text: string) => {
  const hidden = read(text);
  return hidden.reveal([item({ referenceText: hidden.text })]).redacted.text;
};

describe("what is hidden", () => {
  test.each([
    ["Rekening 1234567890", "Rekening [#1]"],
    ["Kartu 4111 1111 1111 1111", "Kartu [#1]"],
    ["081234567890,123", "[#1]"],
    ["4111111111111111,123", "[#1]"],
    ["0812-3456-7890,123", "[#1]"],
    ["Card 4111 1111 1111 1111,0928", "Card [#1]"],
    ["Tabungan IDR 13200123-4567", "Tabungan IDR [#1]"],
    ["Tabungan IDR 12345678 9012", "Tabungan IDR [#1]"],
    ["Mandiri Tabungan IDR 1320012345678", "Mandiri Tabungan IDR [#1]"],
    ["IDPEL PLN | 512345678901", "IDPEL PLN | [#1]"],
    ["BCA-1234-5678-9012", "BCA-[#1]"],
    ["KARTU-4111 1111 1111 1111", "KARTU-[#1]"],
    ["OVO-0812 3456 78", "OVO-[#1]"],
    ["GOPAY081234567890", "GOPAY[#1]"],
    ["BCA-VA-1234567890", "BCA-VA-[#1]"],
    ["123.456.789.012", "[#1]"],
    ["1234 · 5678 · 9012", "[#1]"],
    ["(+62) 812-3456-7890", "(+[#1]"],
    ["NIK\n3174012345678901", "NIK\n[#1]"],
    ['Ke "budi.santoso"@gmail.com', "Ke [@1]"],
    ["Rp 4.111.111.111.111.111", "Rp [#1]"],
    ["4.111.111.111.111.111,00", "[#1]"],
    ["IDR 33,000.00 081234567890", "IDR 33,000.00 [#1]"],
    ["14:30 081234567890", "14:30 [#1]"],
    ["Ref 123456789012 14:30", "Ref [#1] 14:30"],
    ["3 Sep 2025 512345678901", "3 Sep 2025 [#1]"],
    ["September 3, 2025 512345678901", "September 3, 2025 [#1]"],
    ["512345678901 03/09/2025", "[#1] 03/09/2025"],
    ["081234567890 14.30 WIB", "[#1] 14.30 WIB"],
    ["081.234.567.890 IDR", "[#1] IDR"],
    ["IDPEL PLN | 100.000.000.000", "IDPEL PLN | [#1]"],
    ["Try 100.000.000.000", "Try [#1]"],
    ["IDR 0.812.345.678", "IDR [#1]"],
    ["4111:1111:1111:1111", "[#1]"],
    ["08:09:10 4111:1111:1111", "08:09:10 [#1]"],
    ["Rek 1234  -  5678  -  9012", "Rek [#1]"],
    ["Rek 1234\u200b5678\u00ad9012", "Rek [#1]"],
    // A sum beside its marker ends the run, so citing it brings no neighbour back.
    ["Pulsa Telkomsel Rp 50.000 081234567890", "Pulsa Telkomsel Rp 50.000 [#1]"],
    ["Charge USD 13.25 081234567890", "Charge USD 13.25 [#1]"],
    ["081234567890 50.000 IDR", "[#1] 50.000 IDR"],
    ["IDR 150000 081234567890", "IDR 150000 [#1]"],
    ["081234567890 150000 IDR", "[#1] 150000 IDR"],
    ["Rp 5.000 0812 3456 7890", "Rp 5.000 [#1]"],
    ["Rp 1.500.000.000 081234567890", "Rp 1.500.000.000 [#1]"],
    ["Rp 0812 3456 7890", "Rp [#1]"],
    ["Kode [#1234567890123]", "Kode ⟦#[#1]]"],
    ["Order [#12345] 081234567890", "Order ⟦#12345] [#1]"],
    ["Tabungan IDR 0800 000 000,62800000000", "Tabungan IDR [#1]"],
    ["Tabungan IDR 1.2 3456 7890 1", "Tabungan IDR [#1]"],
    ["Rp 0 0 0 0 0 0 0 0 0 0", "Rp [#1]"],
    ["IDR 0.000 0000.0 0", "IDR [#1]"],
    ["Rp 0 081234567890", "Rp 0 [#1]"],
  ])("%s", (text, hidden) => {
    expect(shown(text)).toBe(hidden);
  });

  test("the same digits take the same tag, and addresses count apart", () => {
    expect(shown("081234567890 an. A 0812-3456-7890 an. B 1234567890")).toBe(
      "[#1] an. A [#1] an. B [#2]",
    );
    expect(shown("a@x.test b@x.test a@x.test")).toBe("[@1] [@2] [@1]");
  });

  test("tags count across sender, subject and body", () => {
    const hidden = hide({
      from: "BCA 1234567890 <bca@bca.co.id>",
      subject: "Ke 9876543210",
      text: "Dari 1234567890 ke 9876543210",
    });
    expect(hidden.sender).toBe("BCA [#1] <***@bca.co.id>");
    expect(hidden.subject).toBe("Ke [#2]");
    expect(hidden.text).toBe("Dari [#1] ke [#2]");
  });
});

describe("what stays in place", () => {
  test.each([
    "01/09/2025-30/09/2025",
    "09-25-2025 - 10-25-2025",
    "10/2025 - 11/2025",
    "Rp 1.500.000.000",
    "IDR 10,000,000.00",
    "Saldo 10.000.000,00",
    "03 Sep 2025 08:09:10",
    "03/09/2025,08:09:10",
    "A-FICT26BOOK0002",
    "INV/2026/10/ABC123",
    "Saldo 123456789",
    "Rp 80950 - 10000",
  ])("%s", (text) => {
    expect(shown(text)).toBe(text);
  });
});

describe("what comes back", () => {
  test.each([
    "Rp 80950 - 10000",
    "Cicilan Rp 100000 / 200000",
    "IDR 50000 202509",
    "ORDER-20250903123456",
    "INV-202509030001",
    "IDR 1234567890",
    "IDR 1,000,000,000",
    "Rp1000000000",
    "Order [#12345] dan [@2]",
  ])("%s is exact once cited", (text) => {
    expect(back(text)).toBe(text);
  });

  test("a hidden amount parses as it did before", () => {
    for (const text of ["IDR 1234567890", "IDR 50000 202509", "Rp 80950 - 10000"])
      expect(parseMoney(back(text)), text).toEqual(parseMoney(text));
  });

  test("a tag nothing cites comes back as its last four digits, and an address as [email]", () => {
    const hidden = read("Rekening 1234567890 budi@contoh.test IDR 33,000.00");
    const { items, redacted } = hidden.reveal([
      item({
        accountText: "[#1]",
        itemText: "a [@1]",
        parties: [{ text: "Toko [#1]", role: "payee" }],
      }),
    ]);
    expect(redacted.text).toBe("Rekening ••••7890 [email] IDR 33,000.00");
    expect(items[0]).toMatchObject({
      accountText: "••••7890",
      itemText: "a [email]",
      parties: [{ text: "Toko ••••7890", role: "payee" }],
    });
  });

  test.each(["amountText", "feeText", "totalText", "statedIdrText", "dateText", "timeText", "referenceText"])(
    "digits come back in %s and in no account, name, item or note",
    (field) => {
      const hidden = read("Rekening 1234567890");
      const { items, redacted } = hidden.reveal([
        item({
          [field]: "[#1]",
          accountText: "Rekening [#1]",
          itemText: "[#1]",
          note: "[#1]",
          parties: [{ text: "Rekening [#1]", role: "payee" }],
        }),
      ]);
      expect(items[0]).toMatchObject({
        [field]: "1234567890",
        accountText: "Rekening ••••7890",
        itemText: "••••7890",
        note: "••••7890",
        parties: [{ text: "Rekening ••••7890", role: "payee" }],
      });
      expect(redacted.text).toBe("Rekening 1234567890");
      expect(ground(items[0]!, "Rekening ••••7890", redacted).failed).toEqual(
        field === "amountText" ? [] : ["amountText"],
      );
    },
  );

  test("an address comes back in no field", () => {
    const hidden = read("Ke budi@contoh.test ya");
    const cited = item({ amountText: "[@1]", referenceText: "Ke [@1]", itemText: "[@1]" });
    const { items, redacted } = hidden.reveal([cited]);
    expect(items[0]).toMatchObject({
      amountText: "[email]",
      referenceText: "Ke [email]",
      itemText: "[email]",
    });
    expect(redacted.text).toBe("Ke [email] ya");
  });

  test("a tag the email wrote itself comes back as written, and stands for no number", () => {
    const hidden = read("Order [#1] rek 1234567890");
    expect(hidden.text).toBe("Order ⟦#1] rek [#1]");
    const { items, redacted } = hidden.reveal([
      item({ referenceText: "⟦#1]", itemText: "Order ⟦#1]" }),
    ]);
    expect(items[0]).toMatchObject({ referenceText: "[#1]", itemText: "Order [#1]" });
    expect(redacted.text).toBe("Order [#1] rek ••••7890");
  });

  test("a number spelled two ways takes a spelling that grounds", () => {
    const hidden = read("GOPAY081234567890\nReferensi | 0812-3456-7890");
    const { items, redacted } = hidden.reveal([item({ referenceText: "[#1]" })]);
    expect(items[0]!.referenceText).toBe("0812-3456-7890");
    expect(appearsVerbatim(redacted.text, items[0]!.referenceText!)).toBe(true);
  });

  test("each field takes the spelling found where it was copied from", () => {
    const hidden = read("Ref 2025-0903-123456 lalu No: 20250903123456");
    expect(hidden.text).toBe("Ref [#1] lalu No: [#1]");
    const { items, redacted } = hidden.reveal([
      item({ referenceText: "No: [#1]" }),
      item({ referenceText: "Ref [#1]" }),
    ]);
    expect(items.map((read) => read.referenceText)).toEqual([
      "No: 20250903123456",
      "Ref 2025-0903-123456",
    ]);
    expect(redacted.text).toBe("Ref 2025-0903-123456 lalu No: 20250903123456");
  });

  test("a tag the email never had stays a tag", () => {
    const { items } = read("IDR 5.000").reveal([item({ amountText: "IDR [#9]" })]);
    expect(items[0]!.amountText).toBe("IDR [#9]");
  });

  test("an email that already writes a tag cannot collide", () => {
    expect(shown("Kode [#1] dan [@2] di 1234567890")).toBe("Kode ⟦#1] dan ⟦@2] di [#1]");
    expect(back("Kode [#1] di 1234567890")).toBe("Kode [#1] di 1234567890");
  });
});

test("a category label keeps only the last four of a long number", () => {
  expect(redact("Cicilan 1234567890 budi@contoh.test")).toBe("Cicilan ••••7890 [email]");
});

test.each([
  "a",
  "1 ",
  "a.",
  "1-",
  "Rp ",
  "1:",
  "@",
  "08.",
  "1 - ",
  "12 Sep ",
  '"',
  '"@',
  "IDR ",
  "a-",
  "1_",
  "1/",
  "1,",
  "IDR 1 ",
  "-1234567890",
  "1.000,00 ",
  "1.111.",
  "[#1]",
  "a@b.co ",
])("256 KB of %j takes well under a second", (unit) => {
  const text = unit.repeat((256 * 1024) / unit.length);
  const started = performance.now();
  const hidden = read(text);
  hidden.reveal([item({ referenceText: "[#1]" })]);
  expect(performance.now() - started).toBeLessThan(500);
});
