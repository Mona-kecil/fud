import { afterEach, expect, test, vi } from "vitest";
import { slimHtml } from "../domain/emailBody";
import { grabBookingCode, grabParser, grabTrip } from "../domain/grab";
import { parseEmail, registry, type ParsedGrabReceipt } from "../domain/parsers";
import { grabEmail, grabFixtures } from "./fixtures/grab";

afterEach(() => vi.restoreAllMocks());
const ride = grabFixtures[0];
const tip = grabFixtures[2];
const charge = {
  counterparty: `Grab* ${ride.receipt.bookingCode}`,
  amountMinor: ride.receipt.amountMinor,
  currency: "IDR",
};
const receipts = [ride.receipt, { ...tip.receipt, bookingCode: ride.receipt.bookingCode }];
const rideTrip = { kind: "ride", from: ride.receipt.from, to: ride.receipt.to };

test.each(grabFixtures)("Grab $name parses from slimmed markup", ({ email, receipt }) => {
  for (const html of [email.html, slimHtml(email.html)]) {
    expect(grabParser.parse({ ...email, html })).toEqual({
      type: "grabReceipt",
      grabReceipt: receipt,
    });
    expect(parseEmail({ ...email, html })).toEqual({ status: "grabReceipt", grabReceipt: receipt });
  }
});

test.each(["food-id", "food-myr"])("Grab %s orders stay unrecognized", (name) => {
  const email = grabEmail(name);
  expect(grabParser.parse(email)).toBeNull();
  expect(parseEmail(email)).toEqual({ status: "unrecognized" });
});

test("Grab promos stay unrecognized even with the receipt subject", () => {
  const email = { ...ride.email, html: "<div>Save on your next ride with Grab!</div>" };
  expect(grabParser.parse(email)).toBeNull();
  expect(parseEmail(email)).toEqual({ status: "unrecognized" });
  expect(parseEmail({ ...ride.email, subject: "Your next ride is on sale" })).toEqual({
    status: "unrecognized",
  });
});

test.each([
  "no-reply@grab.com",
  "Grab Indonesia <no-reply@grab.com>",
  " Grab <NO-REPLY@GRAB.COM> ",
])("Grab accepts sender %s", (from) =>
  expect(parseEmail({ ...ride.email, from })).toEqual(parseEmail(ride.email)),
);

test.each([
  "other@example.com",
  "no-reply@grab.com.fake",
  "Grab <no-reply@fakegrab.com>",
  "x@grab.com",
])("Grab rejects sender %s", (from) => {
  expect(grabParser.matchesSender(from)).toBe(false);
  expect(parseEmail({ ...ride.email, from })).toEqual({ status: "unrecognized" });
});

test.each([
  [
    "booking code",
    (html: string) => html.replace(/Booking ID: A-[A-Z0-9]+/, "Booking ID:"),
    "Missing or invalid Grab booking code",
  ],
  ["total", (html: string) => html.replace("Rp12.000", ""), "Invalid Grab total"],
  [
    "pickup",
    (html: string) => html.replace(ride.receipt.from, ""),
    "Missing or invalid Grab ride places",
  ],
  [
    "drop-off",
    (html: string) => html.replace(ride.receipt.to, ""),
    "Missing or invalid Grab ride places",
  ],
])("a Grab ride without %s fails with a reason", (_, breakHtml, reason) => {
  const email = { ...ride.email, html: breakHtml(ride.email.html) };
  expect(() => grabParser.parse(email)).toThrow(reason);
  expect(parseEmail(email)).toEqual({ status: "failed", reason });
});

test.each(["From:", "To:"])("a Grab tip without %s fails with a reason", (label) => {
  const html = tip.email.html.replace(new RegExp(`${label}[^<]+`), label);
  expect(parseEmail({ ...tip.email, html })).toEqual({
    status: "failed",
    reason: "Missing Grab tip places",
  });
});

test.each(["Rp1.23", "Rp-100", "USD 12.000", "Rp999999999999999999"])(
  "Grab rejects invalid total %s",
  (total) => {
    expect(parseEmail({ ...ride.email, html: ride.email.html.replace("Rp12.000", total) })).toEqual(
      { status: "failed", reason: "Invalid Grab total" },
    );
  },
);

test("Grab decodes place entities and keeps names that start with numbers", () => {
  const email = {
    ...ride.email,
    html: ride.email.html.replace(ride.receipt.from, "7 Lantern &amp; Maple &#x1f333;"),
  };
  expect(parseEmail(email)).toMatchObject({ grabReceipt: { from: "7 Lantern & Maple 🌳" } });
});

test("Grab accepts older booking codes", () => {
  expect(
    parseEmail({
      ...ride.email,
      html: ride.email.html.replace(ride.receipt.bookingCode, "A-FICT24CODE00"),
    }),
  ).toMatchObject({ grabReceipt: { bookingCode: "A-FICT24CODE00" } });
  expect(grabBookingCode("gRaB* a-fict24code00")).toBe("A-FICT24CODE00");
});

test.each([
  { bookingCode: "" },
  { bookingCode: "A-fake" },
  { kind: "food" },
  { amountMinor: -1 },
  { amountMinor: 1.5 },
  { amountMinor: Number.MAX_SAFE_INTEGER + 1 },
  { currency: "USD" },
  { from: " " },
  { to: "" },
  { to: null },
])("Grab Receipt validation rejects %j", (fields) => {
  vi.spyOn(grabParser, "parse").mockReturnValue({
    type: "grabReceipt",
    grabReceipt: { ...ride.receipt, ...fields } as ParsedGrabReceipt,
  });
  expect(registry).toContain(grabParser);
  expect(parseEmail(ride.email)).toEqual({
    status: "failed",
    reason: "Parser returned an invalid Grab Receipt",
  });
});

test("an exact-amount Grab ride uses its place names", () => {
  expect(grabTrip(charge, receipts)).toEqual(rideTrip);
});

test("an exact-amount Grab tip uses the ride's place names", () => {
  expect(grabTrip({ ...charge, amountMinor: tip.receipt.amountMinor }, receipts)).toEqual({
    ...rideTrip,
    kind: "tip",
  });
});

test("Grab split ride charges fall back to ride regardless of order and size", () => {
  const splitReceipts = [{ ...ride.receipt, amountMinor: 6_000_000 }, receipts[1]];
  for (const amountMinor of [1_800_000, 4_200_000]) {
    expect(grabTrip({ ...charge, amountMinor }, splitReceipts)).toEqual(rideTrip);
  }
});

test("a Grab tip without a ride uses addresses through the first comma", () => {
  expect(grabTrip(charge, [receipts[1]])).toEqual({
    kind: "tip",
    from: "Jl. Fable 1",
    to: "Jl. Fable 2",
  });
});

test("Grab prefers ride on an exact-amount tie", () => {
  expect(
    grabTrip(charge, [{ ...receipts[1], amountMinor: charge.amountMinor }, ride.receipt]),
  ).toEqual(rideTrip);
});

test("Grab kind matching checks currency as well as amount", () => {
  expect(
    grabTrip({ ...charge, amountMinor: tip.receipt.amountMinor, currency: "USD" }, receipts),
  ).toEqual(rideTrip);
});

test("Grab without a receipt or matching booking code has no trip", () => {
  expect(grabTrip(charge, [])).toBeUndefined();
  expect(grabTrip(charge, [tip.receipt])).toBeUndefined();
});

test.each(["Fictional shop", "Grab", "GrabFood* A-FICT26BOOK0005", "Grab* A-FICT26BOOK0005 extra"])(
  "non-Grab counterparty %s has no trip",
  (counterparty) => {
    expect(grabTrip({ ...charge, counterparty }, receipts)).toBeUndefined();
  },
);

test("Grab credits use the same matching rule", () => {
  const credit = { ...charge, direction: "credit" as const };
  expect(grabTrip(credit, receipts)).toEqual(rideTrip);
  expect(grabTrip({ ...credit, amountMinor: tip.receipt.amountMinor }, receipts)).toEqual({
    ...rideTrip,
    kind: "tip",
  });
});
