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
