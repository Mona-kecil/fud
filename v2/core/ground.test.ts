import { describe, expect, test } from "vitest";
import { blank } from "./fixtures.ts";
import { appearsVerbatim, ground, groundedFields } from "./ground.ts";

const text =
  "Amount | : | IDR 33,000.00\nPayment to | : | Fable & Fern Cafe\nDate | 03 Sep 2025\n08:09:10";
const item = {
  ...blank,
  dateText: "03 Sep 2025",
  timeText: "08:09:10",
  parties: [{ text: "Fable & Fern Cafe", role: "merchant" as const }],
};
const source = { text };

describe("ground", () => {
  test("copied text passes, whitespace aside", () => {
    expect(ground(item, "Fable &  Fern Cafe", source)).toEqual({ failed: [], passed: true });
    expect(appearsVerbatim("a b\n c", "a  b c")).toBe(true);
    expect(appearsVerbatim("a\u00a0b", "a b")).toBe(true);
  });

  test.each([
    ["Rp 1.500", "Total Rp 1.500.000"],
    ["Rp 1.500", "Total Rp 1.500,50"],
    ["500.000", "Total Rp 1.500.000"],
    ["1.500.000", "Total Rp 11.500.000"],
    ["Rp 5", "Total Rp 50"],
    ["Rp 1.", "Total Rp 1.500"],
    [".500", "Total Rp 1.500"],
    ["Rp 1.500", "Total Rp 1.500rb"],
    ["Rp 1.500", "Total Rp 1.500jt"],
    ["8:09", "Waktu 18:09"],
    ["08:09", "Waktu 08:09:10"],
    ["1:30", "Waktu 11:30"],
    ["12:30", "Waktu 12:30PM"],
    ["03-09", "Tanggal 03-09-2025"],
    ["9/2025", "Tanggal 03/9/2025"],
    ["Fable", "Fable26 Cafe"],
    ["Fern", "Fernwood"],
    ["Fern", "Fable-Fern"],
    ["BOOK0004", "Booking A-FICTBOOK0004"],
    ["0001", "REF_0001"],
    ["Rp 10.000", "Diskon -Rp 10.000"],
    ["Rp 10.000", "Diskon \u2212Rp 10.000"],
    ["Rp 10.000", "Diskon | -Rp 10.000"],
    ["Rp 10.000", "Diskon (- Rp 10.000)"],
    ["10.000", "Diskon Rp -10.000"],
    ["10.000", "Diskon Rp-10.000"],
    ["1:30", "Waktu 1:30 PM"],
    ["1:30", "Waktu 1:30 p.m."],
    ["1:30:00,500", "Waktu 1:30:00,500 PM"],
    ["01:30:00", "Waktu 01:30:00 AM"],
    ["14.30", "Jam 14.30 pm"],
    ["2025", "Tanggal 03-09-2025,4"],
    ["Rp 10.000", "Diskon: - Rp 10.000"],
    ["Rp 10.000", "Diskon = - Rp 10.000"],
    ["10.50 USD", "Discount -10.50 USD"],
    ["5000 IDR", "Diskon -5000 IDR"],
    ["1234.500", "Diskon -1234.500"],
    ["05:01:00", "Paid 2026-10-18T05:01:00Z"],
    ["08:09:10", "Waktu 08:09:10 WIB"],
    ["08:09", "Waktu 08:09 wita"],
    ["08:09", "Waktu 08:09 (WIT)"],
    ["08:09", "Waktu 08:09 UTC"],
    ["08:09", "Waktu 08:09 gmt+7"],
    ["08:09:10", "Waktu 08:09:10 +07:00"],
    ["08:09:10", "Waktu 08:09:10+0700"],
    ["10:30:00", "Waktu 10:30:00 -07:00"],
    ["1:30 PM", "Waktu 1:30 PM WIB"],
    ["Rp 25", "Pulsa Rp 25 ribu"],
    ["IDR 1,5", "IDR 1,5 juta"],
    ["••••1111", "Rekening 1234567890"],
    ["••••7890", "Kode 7890"],
    ["Rekening ••••7890", "Tabungan 1234567890"],
  ])("%s is only a piece of %s", (needle, text) => {
    expect(appearsVerbatim(text, needle)).toBe(false);
  });

  test.each([
    ["Rp 1.500", "Bayar Rp 1.500."],
    ["Rp 1.500", "Bayar Rp 1.500, lunas"],
    ["Rp 1.500", "Bayar (Rp 1.500)"],
    ["(Rp 1.500)", "Bayar (Rp 1.500)"],
    ["Rp 1.500", "Bayar Rp 1.500.Terima kasih"],
    ["Rp 1.500", "Rp 1.500.000 lalu Rp 1.500"],
    ["Rp 1.500", "Rp 1.500/bulan"],
    ["Rp 50.000", "Rp 50.000,-"],
    ["50.000", "Total Rp50.000"],
    ["1,000.00", "Total IDR1,000.00"],
    ["2026-10-18", "Paid 2026-10-18T05:01:00Z"],
    ["05:01:00Z", "Paid 2026-10-18T05:01:00Z"],
    ["7890", "Rekening ******7890"],
    ["Fern Cafe", "Fable & Fern Cafe."],
    ["Rp 50.000", "Debit/Rp 50.000"],
    ["50.000 IDR", "50.000 IDR/bulan"],
    ["BRI", "BRI/BUDI SANTOSO"],
    ["BUDI SANTOSO", "BRI/BUDI SANTOSO"],
    ["Rp 50.000", "Total-Rp 50.000"],
    ["Total", "Total-Rp 50.000"],
    ["Rp 10.000", "Total - Rp 10.000"],
    ["Rp 20.000", "Rp 10.000-Rp 20.000"],
    ["-Rp 10.000", "Diskon -Rp 10.000"],
    ["03/09/2025", "03/09/2025,08:09:10"],
    ["08:09:10", "03/09/2025,08:09:10"],
    ["08:09", "08:09-03/09/2025"],
    ["03/09/2025", "08:09-03/09/2025"],
    ["03 Sep 2025", "03 Sep 2025/08:09"],
    ["08:09", "03 Sep 2025/08:09"],
    ["2025-09-03", "2025-09-03-08:09"],
    ["1:30 PM", "Waktu 1:30 PM"],
    ["12:30", "Struk 12:30 amal"],
    ["08:09", "Waktu 08:09 with thanks"],
    ["08:09 WIB", "Waktu 08:09 WIB"],
    ["08:09", "Waktu 08:09 - 08:15"],
    ["Rp 25 ribu", "Pulsa Rp 25 ribu"],
    ["03/09/2025", "03/09/2025,14.30 WIB"],
    ["14.30 WIB", "03/09/2025,14.30 WIB"],
    ["••••7890", "Rekening 1234567890"],
    ["Rekening ••••7890", "Rekening 0812-3456-7890"],
    ["GOPAY••••7890", "Ke GOPAY081234567890"],
  ])("%s is whole in %s", (needle, text) => {
    expect(appearsVerbatim(text, needle)).toBe(true);
  });

  test("a converted amount fails", () => {
    expect(
      ground({ ...item, amountText: "IDR 33000" }, "Fable & Fern Cafe", source).failed,
    ).toEqual(["amountText"]);
  });

  test("a recased or invented party fails", () => {
    expect(ground(item, "fable & fern cafe", source).failed).toEqual(["party"]);
    expect(ground(item, "Someone Else", source)).toEqual({ failed: ["party"], passed: false });
  });

  test("an unset field is not checked", () => {
    expect(
      ground({ ...item, dateText: null, timeText: null }, "Fable & Fern Cafe", source).passed,
    ).toBe(true);
    expect(ground(item, null, source).passed).toBe(true);
  });

  test("a blank field fails because it matches nothing", () => {
    expect(ground({ ...item, referenceText: "  " }, null, source).failed).toEqual([
      "referenceText",
    ]);
  });

  test("the subject and the sender count as source text", () => {
    const withReference = { ...item, referenceText: "INV-77" };
    expect(ground(withReference, null, source).failed).toEqual(["referenceText"]);
    expect(ground(withReference, null, { text, subject: "Receipt INV-77" }).passed).toBe(true);
    expect(
      ground({ ...item, parties: [{ text: "Fiction Bank", role: "bank" }] }, "Fiction Bank", {
        text,
        sender: "Fiction Bank <alerts@example.test>",
      }).passed,
    ).toBe(true);
  });

  test("a phrase cannot straddle the end of the text and the start of the subject", () => {
    const straddling = { ...item, referenceText: "08:09:10 Receipt" };
    expect(ground(straddling, null, { text, subject: "Receipt" }).failed).toEqual([
      "referenceText",
    ]);
  });

  const charged = { ...blank, amountText: "Rp 33.000", feeText: "Rp 2.500" };
  const failing = (printed: string) =>
    ground(charged, null, { text: `Rp 33.000\nRp 2.500\n${printed}` }).failed;

  test.each([
    "Total Bayar | : | Rp 33.000",
    "Jumlah Pembayaran\nRp 33.000",
    "Amount paid: Rp 33.000",
    "Total Payment (IDR) | 33.000",
    "TOTAL Rp 33.000",
  ])("a fee added to a total the email prints otherwise fails: %s", (printed) => {
    expect(failing(printed)).toEqual(["totalText"]);
  });

  test.each([
    "Total\nRp 35.500",
    "Total | : | IDR 35,500.00",
    "Total Rp 33.000 | Total Bayar Rp 35.500",
    "Subtotal Rp 33.000",
    "Sub Total Rp 33.000",
    "Total Biaya Rp 2.500",
    "Total 2 item",
    "Biaya Rp 2.500",
  ])("a fee added with no total against it passes: %s", (printed) => {
    expect(failing(printed)).toEqual([]);
  });

  test("a dinar total is read to its thousandth", () => {
    const dinars = { ...blank, amountText: "KWD 1234.500", feeText: "KWD 1.067" };
    const at = (total: string) =>
      ground(dinars, null, { text: `KWD 1234.500 biaya KWD 1.067 Total ${total}` }).failed;
    expect(at("1235.567")).toEqual([]);
    expect(at("1235.560")).toEqual(["totalText"]);
  });

  test("every failing field is named", () => {
    const wrong = {
      ...item,
      amountText: "IDR 1",
      feeText: "IDR 2",
      totalText: "IDR 7",
      statedIdrText: "IDR 8",
    };
    expect(ground(wrong, null, source).failed).toEqual([
      "amountText",
      "feeText",
      "totalText",
      "statedIdrText",
    ]);
  });

  test("each text field of an item is checked", () => {
    for (const field of groundedFields) {
      const failing = ground({ ...item, [field]: "absent from the email" }, null, source);
      expect(failing.failed, field).toEqual([field]);
    }
  });

  test("the checked fields are the Text fields of an item", () => {
    expect([...groundedFields].sort()).toEqual(
      [
        "accountText",
        "amountText",
        "dateText",
        "feeText",
        "itemText",
        "referenceText",
        "statedIdrText",
        "timeText",
        "totalText",
      ].sort(),
    );
  });
});
