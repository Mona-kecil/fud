import { expect, test } from "vitest";
import { bcaParser } from "../convex/bca";
import { slimHtml } from "../convex/emailBody";
import { parseEmail } from "../convex/parsers";
import {
  bcaQrisEmail,
  bcaQrisTransaction,
  bcaVirtualAccountEmail,
  bcaVirtualAccountTransaction,
} from "./fixtures/bca";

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

test("sender matching accepts the BCA address and rejects lookalikes", () => {
  for (const sender of ["bca@bca.co.id", "BCA@BCA.CO.ID", "Bank <BCA@BCA.CO.ID>"]) {
    expect(bcaParser.matchesSender(sender)).toBe(true);
  }
  for (const sender of ["bca@bca.co.id.fake", "Other <other@bca.co.id>", "bca@bca.co.id>"]) {
    expect(bcaParser.matchesSender(sender)).toBe(false);
  }
});

test("login codes and unsuccessful journals remain unrecognized", () => {
  expect(parseEmail({ ...bcaQrisEmail, subject: "Your login code" })).toEqual({
    status: "unrecognized",
  });
  expect(
    parseEmail({ ...bcaQrisEmail, html: bcaQrisEmail.html.replace("Successful", "Pending") }),
  ).toEqual({ status: "unrecognized" });
});

test.each([
  ["Total Payment", "Other Amount", "Missing Total Payment"],
  ["03 Sep 2025 08:09:10", "31 Sep 2025 08:09:10", "Invalid Transaction Date"],
  ["03 Sep 2025 08:09:10", "03 Sep 2025 24:09:10", "Invalid Transaction Date"],
  ["IDR 42,750.25", "IDR 42,75.25", "Invalid Total Payment"],
])("a journal with %s replaced by %s fails", (value, replacement, reason) => {
  expect(
    parseEmail({ ...bcaQrisEmail, html: bcaQrisEmail.html.replace(value, replacement) }),
  ).toEqual({
    status: "failed",
    reason,
  });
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
