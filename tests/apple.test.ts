import { expect, test } from "vitest";
import { appleParser } from "../domain/apple";
import { slimHtml } from "../domain/emailBody";
import { parseEmail, registry } from "../domain/parsers";
import { appleFixtures } from "./fixtures/apple";

const first = appleFixtures[0];

function expectBoth(html: string, fixture: (typeof appleFixtures)[number], expected: unknown) {
  expect(parseEmail({ ...fixture.email, html })).toEqual(expected);
  expect(parseEmail({ ...fixture.email, html: slimHtml(html) })).toEqual(expected);
}

function duplicateItem(html: string, free = false): string {
  const marker = html.includes('class="subscription-lockup"')
    ? 'class="subscription-lockup"'
    : 'style="max-height:114px;"';
  const start = html.lastIndexOf("<tr", html.indexOf(marker));
  let depth = 0;
  for (const tag of html.slice(start).matchAll(/<\/?tr\b[^>]*>/g)) {
    depth += tag[0].startsWith("</") ? -1 : 1;
    if (depth !== 0) continue;
    const end = start + tag.index + tag[0].length;
    let row = html.slice(start, end);
    if (free) row = row.replace(/Rp(?:&nbsp;|\s)+[\d.,]+/g, "Rp&nbsp;0");
    return html.slice(0, end) + row + html.slice(end);
  }
  throw new Error("Fixture item row is missing");
}

test("Apple is last in the registry", () => {
  expect(registry.at(-1)).toBe(appleParser);
});

test.each(appleFixtures)("the registry reads $name raw and slimmed", (fixture) => {
  expectBoth(fixture.email.html, fixture, {
    status: "parsed",
    parserId: "apple-receipt",
    transaction: fixture.transaction,
  });
});

test.each(["owner@example.com", "Another Owner <other@example.com>"])(
  "the outer sender %s does not select Apple receipts",
  (from) => {
    expect(parseEmail({ ...first.email, from })).toEqual(parseEmail(first.email));
  },
);

test.each([
  "Your receipt from Apple.",
  "Fwd: Your receipt from Apple",
  "Fwd: Your invoice from Apple. extra",
  "Fwd: Other email",
])("the subject %s returns null", (subject) => {
  expect(appleParser.parse({ ...first.email, subject })).toBeNull();
  expect(parseEmail({ ...first.email, subject })).toEqual({ status: "unrecognized" });
});

test.each([
  "other@example.com",
  "no_reply@email.apple.com.fake",
  "no_reply@apple.com",
  "no_reply@fakeemail.apple.com",
])("a forwarded sender %s returns null", (sender) => {
  const html = first.email.html.replace("no_reply@email.apple.com", sender);
  expectBoth(html, first, { status: "unrecognized" });
});

test("a different Apple email address is accepted", () => {
  expectBoth(
    first.email.html.replace("no_reply@email.apple.com", "billing@email.apple.com"),
    first,
    {
      status: "parsed",
      parserId: "apple-receipt",
      transaction: first.transaction,
    },
  );
});

test("a body without Mail's forwarded marker returns null", () => {
  expectBoth(first.email.html.replace("Begin forwarded message:", "Other message:"), first, {
    status: "unrecognized",
  });
});

test.each(appleFixtures)("$name without the forwarded Date fails", (fixture) => {
  expectBoth(fixture.email.html.replace("Date: ", "Sent: "), fixture, {
    status: "failed",
    reason: "Missing forwarded Date",
  });
});

test.each([
  "31 February 2023 at 00.12.34 GMT+7",
  "14 Unknown 2023 at 00.12.34 GMT+7",
  "14 February 2023 at 24.12.34 GMT+7",
  "14 February 2023 at 00.60.34 GMT+7",
  "14 February 2023 at 00.12.60 GMT+7",
  "14 February 2023 at 00.12.34",
  "14 February 2023 at 00.12.34 GMT+15",
  "14 February 2023 at 00.12.34 GMT+5:60",
  "14 February 2023 at 00.12.34 GMT+14:30",
])("an unreadable forwarded Date fails: %s", (date) => {
  expectBoth(first.email.html.replace("14 February 2023 at 00.12.34 GMT+7", date), first, {
    status: "failed",
    reason: "Invalid forwarded Date",
  });
});

test.each([
  ["GMT-8", Date.UTC(2023, 1, 14, 8, 12, 34)],
  ["GMT+5:30", Date.UTC(2023, 1, 13, 18, 42, 34)],
  ["GMT+0", Date.UTC(2023, 1, 14, 0, 12, 34)],
])("the forwarded Date uses its %s offset", (offset, occurredAt) => {
  expectBoth(first.email.html.replace("GMT+7", offset), first, {
    status: "parsed",
    parserId: "apple-receipt",
    transaction: { ...first.transaction, occurredAt },
  });
});

test.each(appleFixtures)("$name rejects an item price that differs from the total", (fixture) => {
  const html = fixture.email.html.replace(/Rp(?:&nbsp;|\s)+[\d.,]+/, "Rp&nbsp;123.456,78");
  expectBoth(html, fixture, { status: "failed", reason: "Apple item price differs from total" });
});

test.each(appleFixtures)("$name rejects a foreign currency", (fixture) => {
  expectBoth(fixture.email.html.replace(/Rp(?:&nbsp;|\s)/g, "USD "), fixture, {
    status: "failed",
    reason: "Unsupported Apple currency",
  });
});

test.each(appleFixtures)("$name with zero price and total returns null", (fixture) => {
  expectBoth(fixture.email.html.replace(/Rp(?:&nbsp;|\s)+[\d.,]+/g, "Rp&nbsp;0"), fixture, {
    status: "unrecognized",
  });
});

test.each(appleFixtures)("$name rejects a second item", (fixture) => {
  expectBoth(duplicateItem(fixture.email.html), fixture, {
    status: "failed",
    reason: "Apple order has more than one item",
  });
});

test("a second item with a zero price still fails", () => {
  expectBoth(duplicateItem(first.email.html, true), first, {
    status: "failed",
    reason: "Apple order has more than one item",
  });
});

test("the charged amount after the card line must match the item", () => {
  const html = first.email.html.replace(
    /(?<=MasterCard •••• 4242[\s\S]*?)Rp&nbsp;275\.000/,
    "Rp&nbsp;1.000",
  );
  expectBoth(html, first, { status: "failed", reason: "Apple item price differs from total" });
});

test("the older desktop and mobile copies must agree", () => {
  const fixture = appleFixtures[3];
  expectBoth(fixture.email.html.replace("Star Orchard", "Other Title"), fixture, {
    status: "failed",
    reason: "Apple receipt copies differ",
  });
});

test.each(["Rp 1.23", "Rp -100", "Rp 1.000,1", "Rp 999999999999999999"])(
  "an invalid amount fails: %s",
  (amount) => {
    expectBoth(first.email.html.replace(/Rp&nbsp;275\.000/g, amount), first, {
      status: "failed",
      reason: "Invalid Apple amount",
    });
  },
);
