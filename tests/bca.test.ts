import { expect, test } from "vitest";
import { bcaCashParser, bcaParser } from "../convex/bca";
import { slimHtml } from "../convex/emailBody";
import { parseEmail } from "../convex/parsers";
import {
  bcaQrisEmail,
  bcaQrisTransaction,
  bcaVirtualAccountEmail,
  bcaVirtualAccountTransaction,
} from "./fixtures/bca";
import { bcaLayouts } from "./fixtures/bca-layouts";

function layout(name: string) {
  const fixture = bcaLayouts.find((entry) => entry.name === name);
  if (!fixture) throw new Error("Missing test fixture");
  return fixture;
}

test.each(bcaLayouts)("the registry reads $name", ({ email, transaction }) => {
  const expected = transaction
    ? {
        status: "parsed",
        parserId:
          email.subject === "Internet Transaction Journal" ? bcaParser.id : bcaCashParser.id,
        transaction,
      }
    : { status: "unrecognized" };
  expect(parseEmail(email)).toEqual(expected);
  expect(parseEmail({ ...email, html: slimHtml(email.html!) })).toEqual(expected);
});

test.each([
  ["QRIS", bcaQrisEmail, bcaQrisTransaction],
  ["virtual account", bcaVirtualAccountEmail, bcaVirtualAccountTransaction],
])("the registry reads the %s fixture", (_, email, transaction) => {
  expect(parseEmail(email)).toEqual({
    status: "parsed",
    parserId: "bca-internet-transaction-journal",
    transaction,
  });
  expect(parseEmail({ ...email, html: slimHtml(email.html) })).toEqual(parseEmail(email));
});

test.each([bcaParser, bcaCashParser])("$id rejects sender lookalikes", (parser) => {
  for (const sender of ["bca@bca.co.id", "BCA@BCA.CO.ID", "Bank <BCA@BCA.CO.ID>"]) {
    expect(parser.matchesSender(sender)).toBe(true);
  }
  for (const sender of ["bca@bca.co.id.fake", "Other <other@bca.co.id>", "bca@bca.co.id>"]) {
    expect(parser.matchesSender(sender)).toBe(false);
  }
});

test("each Parser returns null for subjects it does not own", () => {
  const cash = layout("bca-en-cash-withdrawal-1").email;
  expect(bcaParser.parse(cash)).toBeNull();
  expect(bcaCashParser.parse(bcaQrisEmail)).toBeNull();
  for (const parser of [bcaParser, bcaCashParser]) {
    expect(
      parser.parse({ ...bcaQrisEmail, subject: "Your login code", html: undefined }),
    ).toBeNull();
  }
  expect(parseEmail({ ...bcaQrisEmail, subject: "Your login code" })).toEqual({
    status: "unrecognized",
  });
});

test.each(["Failed", "Gagal", "TIDAK BERHASIL", "Pending"])(
  "%s receipts return null before reading money",
  (status) => {
    for (const name of ["bca-en-bank-transfer-1", "bca-id-cash-withdrawal-1"]) {
      const { email } = layout(name);
      const html = email
        .html!.replace(/Successful|Berhasil/, status)
        .replace(/IDR [\d,.]+/g, "unreadable amount");
      expect(parseEmail({ ...email, html })).toEqual({ status: "unrecognized" });
    }
  },
);

test.each([
  ["Jan", 0],
  ["Feb", 1],
  ["Mar", 2],
  ["Apr", 3],
  ["Mei", 4],
  ["Jun", 5],
  ["Jul", 6],
  ["Agu", 7],
  ["Sep", 8],
  ["Okt", 9],
  ["Nov", 10],
  ["Des", 11],
  ["Januari", 0],
  ["Februari", 1],
  ["Maret", 2],
  ["April", 3],
  ["Juni", 5],
  ["Juli", 6],
  ["Agustus", 7],
  ["September", 8],
  ["Oktober", 9],
  ["November", 10],
  ["Desember", 11],
])("the Indonesian month %s uses UTC+7", (month, index) => {
  const { email, transaction } = layout("bca-id-qris-1");
  expect(
    parseEmail({ ...email, html: email.html!.replace("03 Mei 2025", `03 ${month} 2025`) }),
  ).toEqual({
    status: "parsed",
    parserId: bcaParser.id,
    transaction: { ...transaction, occurredAt: Date.UTC(2025, index, 3, 1, 9, 10) },
  });
});

test("Jakarta midnight and leap day keep the transaction date", () => {
  expect(
    parseEmail({
      ...bcaQrisEmail,
      html: bcaQrisEmail.html.replace("03 Sep 2025 08:09:10", "29 Feb 2024 00:09:10"),
    }),
  ).toEqual({
    status: "parsed",
    parserId: bcaParser.id,
    transaction: { ...bcaQrisTransaction, occurredAt: Date.UTC(2024, 1, 28, 17, 9, 10) },
  });
});

test.each([
  ["Total Payment", "Other Amount", "Missing Total Payment"],
  ["Status", "Other Status", "Missing Status"],
  ["Payment to", "Other Counterparty", "Missing counterparty"],
  ["Transaction Date", "Other Date", "Missing Transaction Date"],
  ["03 Sep 2025 08:09:10", "31 Sep 2025 08:09:10", "Invalid Transaction Date"],
  ["03 Sep 2025 08:09:10", "03 Sep 2025 24:09:10", "Invalid Transaction Date"],
  ["03 Sep 2025 08:09:10", "29 Feb 2025 08:09:10", "Invalid Transaction Date"],
  ["03 Sep 2025 08:09:10", "03 Foo 2025 08:09:10", "Invalid Transaction Date"],
  ["IDR 42,750.25", "IDR 42,75.25", "Invalid Total Payment"],
  ["IDR 42,750.25", "IDR 9007199254740992.00", "Invalid Total Payment"],
])("a journal with %s replaced by %s fails", (value, replacement, reason) => {
  expect(
    parseEmail({ ...bcaQrisEmail, html: bcaQrisEmail.html.replace(value, replacement) }),
  ).toEqual({
    status: "failed",
    reason,
  });
});

test.each([bcaQrisEmail, layout("bca-en-cash-withdrawal-1").email])(
  "an owned receipt without HTML fails",
  (email) => {
    expect(parseEmail({ ...email, html: undefined })).toEqual({
      status: "failed",
      reason: "Missing HTML",
    });
  },
);

test("a positive pocket deposit debits the source account and names the pocket", () => {
  const { email } = layout("bca-en-pocket-1");
  expect(parseEmail({ ...email, html: email.html!.replace("IDR 0.00", "IDR 33,000.00") })).toEqual({
    status: "parsed",
    parserId: bcaParser.id,
    transaction: {
      amountMinor: 3_300_000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Sample Pocket",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  });
});

test.each(["bca-en-qris-1", "bca-id-qris-1", "bca-en-cash-deposit-1"])(
  "a zero amount in %s returns null",
  (name) => {
    const { email } = layout(name);
    expect(parseEmail({ ...email, html: email.html!.replace(/IDR [\d,.]+/g, "IDR 0.00") })).toEqual(
      {
        status: "unrecognized",
      },
    );
  },
);

test("a transfer adds the same-currency fee without rounding away hundredths", () => {
  const { email, transaction } = layout("bca-en-bank-transfer-1");
  const html = email
    .html!.replace("IDR 33,000.00", "IDR 33,000.25")
    .replace("IDR 2,500.00", "IDR 2,500.50");
  expect(parseEmail({ ...email, html })).toEqual({
    status: "parsed",
    parserId: bcaParser.id,
    transaction: { ...transaction, amountMinor: 3_550_075 },
  });
});

test.each(["bca-en-bank-transfer-1", "bca-en-qris-transfer-1", "bca-id-virtual-account-1"])(
  "%s rejects a fee in another currency even when a total exists",
  (name) => {
    const { email } = layout(name);
    expect(
      parseEmail({ ...email, html: email.html!.replace("IDR 2,500.00", "USD 2,500.00") }),
    ).toEqual({
      status: "failed",
      reason: "Fee currency differs from account",
    });
  },
);

test.each([
  ["IDR 33,000.00", "unknown", "Invalid Amount"],
  ["IDR 2,500.00", "IDR 2,50.00", "Invalid Fee"],
  ["IDR 2,500.00", "", "Missing Fee"],
  ["IDR 33,000.00", "IDR 90071992547409.91", "Invalid account amount"],
])("an unreadable transfer fails with a field-only reason", (value, replacement, reason) => {
  const { email } = layout("bca-en-bank-transfer-1");
  expect(parseEmail({ ...email, html: email.html!.replace(value, replacement) })).toEqual({
    status: "failed",
    reason,
  });
});

test.each(["bca-en-currency-transfer-1", "bca-id-currency-transfer-1"])(
  "%s rejects a destination amount that differs from the source currency",
  (name) => {
    const { email } = layout(name);
    expect(
      parseEmail({
        ...email,
        html: email.html!.replace("IDR - Indonesian Rupiah", "USD - US Dollar"),
      }),
    ).toEqual({ status: "failed", reason: "Missing account-side amount" });
  },
);

test("a foreign-currency source uses its shown amount and currency", () => {
  const { email, transaction } = layout("bca-en-currency-transfer-1");
  expect(parseEmail({ ...email, html: email.html!.replaceAll("IDR", "USD") })).toEqual({
    status: "parsed",
    parserId: bcaParser.id,
    transaction: { ...transaction, currency: "USD" },
  });
});

test("missing Status is accepted only for the beneficiary-removal notice", () => {
  const { email } = layout("bca-en-beneficiary-removal-1");
  expect(
    parseEmail({
      ...email,
      html: email.html!.replace(
        "You have just removed a beneficiary account through myBCA.",
        "Other notice.",
      ),
    }),
  ).toEqual({ status: "failed", reason: "Missing Status" });
});

test("cell text decodes entities and collapses whitespace", () => {
  const html = bcaQrisEmail.html.replace(
    "Fable &amp; Fern &#x43;afe",
    "  Fable&nbsp; &amp; <span>Fern</span> &#67;afe &quot;Annex&quot;  ",
  );
  expect(parseEmail({ ...bcaQrisEmail, html })).toEqual({
    status: "parsed",
    parserId: bcaParser.id,
    transaction: { ...bcaQrisTransaction, counterparty: 'Fable & Fern Cafe "Annex"' },
  });
});
