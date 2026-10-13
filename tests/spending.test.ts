import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Doc } from "../convex/_generated/dataModel";
import { groups } from "../convex/groups";
import { merchantName, payeeKey } from "../convex/payee";
import schema from "../convex/schema";
import { grabFixtures } from "./fixtures/grab";
import { klikbcaPurchaseEmail, klikbcaPurchaseTransaction } from "./fixtures/klikbca";

const modules = import.meta.glob("../convex/**/*.{ts,js}");
const setup = () => convexTest(schema, modules).withIdentity({ subject: "user_owner" });
const at = (date: string) => Date.parse(date);
type Transaction = Pick<
  Doc<"transactions">,
  "amountMinor" | "currency" | "direction" | "counterparty" | "occurredAt"
>;
const transaction = (
  counterparty: string,
  amountMinor: number,
  date = "2026-10-02T12:00:00+07:00",
  fields: Partial<Transaction> = {},
): Transaction => ({
  counterparty,
  amountMinor,
  currency: "IDR",
  direction: "debit",
  occurredAt: at(date),
  ...fields,
});
async function seed(t: ReturnType<typeof setup>, transactions: Transaction[]) {
  return t.run(async (ctx) => {
    const emailId = await ctx.db.insert("inboundEmails", {
      gmailMessageId: "fictional-spending",
      from: "bank@example.com",
      subject: "Test receipt",
      receivedAt: 0,
      parse: { status: "unrecognized" },
    });
    const rows = [];
    for (const transaction of transactions) {
      const id = await ctx.db.insert("transactions", {
        ...transaction,
        emailId,
        parserId: "fixture",
      });
      rows.push((await ctx.db.get(id))!);
    }
    return rows;
  });
}

beforeEach(() => vi.stubEnv("OWNER_WORKOS_USER_ID", "user_owner"));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test("month returns Against for the open month and matches current Trends values", async () => {
  const t = setup();
  await seed(t, [
    ...["06", "07", "08", "09"].flatMap((month, index) => [
      transaction("Fictional cafe", (index + 1) * 100, `2026-${month}-09T23:59:59.999+07:00`),
      transaction("Fictional rent", (index + 1) * 1000, `2026-${month}-30T23:59:59.999+07:00`),
    ]),
    transaction("Fictional cafe", 400, "2026-10-09T23:59:59.999+07:00"),
    transaction("Fictional cafe", 9999, "2026-10-10T00:00:00+07:00"),
    transaction("Fictional stranger", 50, "2026-10-01T00:00:00+07:00"),
    transaction("Fictional account", 99999, "2026-10-01T00:00:00+07:00"),
  ]);
  await t.mutation(api.spending.setPayeeGroup, { counterparty: "Fictional cafe", group: "food" });
  await t.mutation(api.spending.setPayeeGroup, { counterparty: "Fictional rent", group: "rent" });
  await t.mutation(api.spending.setPayeeGroup, { counterparty: "Fictional account", group: "own" });
  const current = (await t.query(api.spending.month, { month: "2026-10", throughDay: 9 }))!;
  expect(current.against).toEqual([
    { group: "food", amountMinor: 400, usualMinor: 250 },
    { group: "rent", amountMinor: 0, usualMinor: 0 },
    { group: null, amountMinor: 50, usualMinor: 0 },
  ]);
  const trends = (await t.query(api.spending.trends, { today: "2026-10-09" }))!;
  expect(current.against).toEqual(
    trends.groups.map(({ group, amountMinor, usualMinor }) => ({ group, amountMinor, usualMinor })),
  );
  const past = (await t.query(api.spending.month, { month: "2026-09" }))!;
  expect(past.against).toEqual([
    { group: "food", amountMinor: 400, usualMinor: 200 },
    { group: "rent", amountMinor: 4000, usualMinor: 2000 },
  ]);
});

test("the shared Owner gate protects a nonempty Against list", async () => {
  const t = convexTest(schema, modules);
  await seed(t, [transaction("Fictional cafe", 100)]);
  const owner = t.withIdentity({ subject: "user_owner" });
  const args = { month: "2026-10", throughDay: 2 };
  expect((await owner.query(api.spending.month, args))!.against).toEqual([
    { group: null, amountMinor: 100, usualMinor: null },
  ]);
  for (const client of [t, t.withIdentity({ subject: "user_intruder" })])
    expect(await client.query(api.spending.month, args)).toBeNull();
  vi.stubEnv("OWNER_WORKOS_USER_ID", "");
  expect(await owner.query(api.spending.month, args)).toBeNull();
});

test("payee returns null for signed-out, non-Owner, and an unset Owner", async () => {
  const t = convexTest(schema, modules);
  const args = { name: "LANTERN CAFE", today: "2026-10-09" };
  await seed(t, [transaction("Lantern cafe", 100)]);
  const owner = t.withIdentity({ subject: "user_owner" });
  expect((await owner.query(api.spending.payee, args))!.count).toBe(1);
  for (const client of [t, t.withIdentity({ subject: "user_intruder" })])
    expect(await client.query(api.spending.payee, args)).toBeNull();
  vi.stubEnv("OWNER_WORKOS_USER_ID", "");
  expect(await owner.query(api.spending.payee, args)).toBeNull();
});

test.each(["", " \t\n", "X".repeat(201)])("payee rejects invalid name %j", async (name) => {
  await expect(setup().query(api.spending.payee, { name, today: "2026-10-09" })).rejects.toThrow(
    "1 to 200 characters",
  );
});

test.each([
  "bad",
  "2026-10",
  "2026-1-01",
  "2026-00-01",
  "2026-13-01",
  "2026-10-00",
  "2026-10-32",
  "2026-02-29",
  "2026-04-31",
  "2026-10-01\n",
])("payee rejects malformed today %j", async (today) => {
  await expect(setup().query(api.spending.payee, { name: "LANTERN CAFE", today })).rejects.toThrow(
    "YYYY-MM-DD",
  );
});

test("payee accepts the name limit and a leap date and handles a missing Payee", async () => {
  expect(
    await setup().query(api.spending.payee, { name: "X".repeat(200), today: "2024-02-29" }),
  ).toMatchObject({
    name: "X".repeat(200),
    count: 0,
    suggestedGroup: null,
    transactions: [],
    months: [],
  });
});

test("payee reads all history for one key, normalizes counterparties, and keeps foreign and credit rows", async () => {
  const t = setup();
  const rows = await seed(t, [
    transaction("Lantern cafe", 100, "2024-01-01T00:00:00+07:00"),
    transaction(" LANTERN\t  CAFE ", 200, "2026-10-01T00:00:00+07:00"),
    transaction("lantern Cafe", 50, "2026-10-02T00:00:00+07:00", { direction: "credit" }),
    transaction("LANTERN CAFE", 999, "2026-10-03T00:00:00+07:00", { currency: "USD" }),
    transaction("Maple market", 999),
  ]);
  const args = { name: "LANTERN CAFE", today: "2026-10-09" };
  const payee = (await t.query(api.spending.payee, args))!;
  expect(payee.transactions).toEqual(
    rows
      .slice(0, 4)
      .reverse()
      .map((row) => ({ ...row, group: null, big: false })),
  );
  expect(payee).toMatchObject({
    name: "LANTERN CAFE",
    counterparty: "LANTERN CAFE",
    group: null,
    spentMinor: 250,
    count: 4,
    averageDebitMinor: 150,
    firstDate: "2024-01-01",
    latestDate: "2026-10-03",
    suggestedGroup: "food",
  });
  expect(payee.months).toHaveLength(12);
  await t.mutation(api.spending.setPayeeGroup, { counterparty: "Lantern cafe", group: "own" });
  expect(await t.query(api.spending.payee, args)).toMatchObject({
    group: "own",
    spentMinor: 250,
    suggestedGroup: null,
  });
});

test("payee collapses GRAB booking codes and shares receipt trip matching with month", async () => {
  const t = setup();
  const { email, receipt } = grabFixtures[0];
  await t.mutation(internal.inboundEmails.receive, { email });
  await seed(t, [
    transaction(`gRaB* ${receipt.bookingCode}`, receipt.amountMinor),
    transaction(" GRAB* A-FICTOTHER ", 100, "2026-10-01T00:00:00+07:00"),
    transaction("Lantern cafe", 999),
  ]);
  const payee = (await t.query(api.spending.payee, { name: "GRAB", today: "2026-10-09" }))!;
  const month = (await t.query(api.spending.month, { month: "2026-10" }))!;
  expect(payee.transactions).toHaveLength(2);
  expect(payee.transactions).toEqual(
    month.transactions.filter(({ counterparty }) => payeeKey(counterparty) === "GRAB"),
  );
  expect(payee.transactions[0].trip).toEqual({ kind: "ride", from: receipt.from, to: receipt.to });
  expect(payee.transactions[1]).not.toHaveProperty("trip");
  expect(payee.suggestedGroup).toBe("transport");
});

test("month suggests Groups for distinct Not grouped Payees in the shown month only", async () => {
  const t = setup();
  await seed(t, [
    transaction("Lantern cafe", 100),
    transaction(" LANTERN  CAFE ", 200),
    transaction("Maple apotek", 300),
    transaction("Birch market", 400),
    transaction("Willow hotel", 500),
    transaction("Cedar kopi", 600, "2026-09-01T00:00:00+07:00"),
    transaction("Birch north", 700, "2026-09-01T00:00:00+07:00"),
    transaction("Elm gallery", 800),
  ]);
  await t.mutation(api.spending.setPayeeGroup, { counterparty: "Maple apotek", group: "health" });
  await t.mutation(api.spending.setPayeeGroup, { counterparty: "Willow hotel", group: "own" });
  await t.mutation(api.spending.setPayeeGroup, { counterparty: "Birch north", group: "shopping" });
  expect((await t.query(api.spending.month, { month: "2026-10" }))!.suggestions).toEqual([
    { name: "LANTERN CAFE", group: "food" },
    { name: "BIRCH MARKET", group: "shopping" },
  ]);
  expect((await t.query(api.spending.month, { month: "2026-09" }))!.suggestions).toEqual([
    { name: "CEDAR KOPI", group: "food" },
  ]);
  expect(
    (await t.query(api.spending.payee, { name: "BIRCH MARKET", today: "2026-10-09" }))!
      .suggestedGroup,
  ).toBe("shopping");
  const payees = await t.run((ctx) => ctx.db.query("payees").collect());
  expect(payees).toHaveLength(3);
});

test("month returns the Everyday and Big split, Big flags, and Everyday normal and Pace", async () => {
  const t = setup();
  await seed(t, [
    ...["07", "08", "09"].flatMap((month, index) => [
      transaction("Fictional cafe", (index + 1) * 100, `2026-${month}-01T00:00:00+07:00`),
      transaction("Fictional rent", (index + 1) * 200_000_000, `2026-${month}-01T00:00:00+07:00`),
    ]),
    transaction("Fictional cafe", 300),
    transaction("Fictional below threshold", 79_999_999),
    transaction("Fictional threshold", 80_000_000),
    transaction("Fictional rent", 100),
    transaction("Fictional rent", 50, undefined, { direction: "credit" }),
    transaction("Fictional own", 500_000_000),
    transaction("Fictional rent", 500_000_000, undefined, { currency: "USD" }),
  ]);
  await t.mutation(api.spending.setPayeeGroup, { counterparty: "Fictional rent", group: "rent" });
  await t.mutation(api.spending.setPayeeGroup, { counterparty: "Fictional own", group: "own" });
  const month = (await t.query(api.spending.month, { month: "2026-10", throughDay: 2 }))!;
  expect(month).toMatchObject({
    spentMinor: 160_000_349,
    everydayMinor: 80_000_299,
    bigMinor: 80_000_050,
    normalMinor: 200,
  });
  expect(month.pace.everydayMinor).toEqual([0, 80_000_299]);
  expect(month.transactions.map(({ big }) => big)).toEqual([
    false,
    false,
    true,
    true,
    true,
    false,
    false,
  ]);
  expect(month.everydayMinor + month.bigMinor).toBe(month.spentMinor);
});

test("trends reads its twelve-month Jakarta window and returns the split, Group usual, and partial current month", async () => {
  const t = setup();
  await seed(t, [
    transaction("Fictional cafe", 999, "2024-01-01T00:00:00+07:00"),
    transaction("Fictional old group", 999, "2025-10-31T16:59:59.999Z"),
    ...["07-31", "08-31", "09-30"].map((date, index) =>
      transaction("Fictional cafe", (index + 1) * 100, `2026-${date}T00:00:00+07:00`),
    ),
    transaction("Fictional cafe", 400, "2026-10-09T23:59:59.999+07:00"),
    transaction("Fictional rent", 500, "2026-10-01T00:00:00+07:00"),
    transaction("Fictional rent", 200, "2026-10-02T00:00:00+07:00", { direction: "credit" }),
    transaction("Fictional own", 9000, "2026-10-01T00:00:00+07:00"),
    transaction("Fictional foreign", 9000, "2026-10-01T00:00:00+07:00", { currency: "USD" }),
    transaction("Fictional future", 999, "2026-10-10T00:00:00+07:00"),
  ]);
  for (const [counterparty, group] of [
    ["Fictional cafe", "food"],
    ["Fictional rent", "rent"],
    ["Fictional own", "own"],
    ["Fictional old group", "education"],
    ["Fictional future", "travel"],
  ] as const)
    await t.mutation(api.spending.setPayeeGroup, { counterparty, group });
  const trends = (await t.query(api.spending.trends, { today: "2026-10-09" }))!;
  expect(trends.today).toBe("2026-10-09");
  expect(trends.months).toHaveLength(12);
  expect(trends.months[0].month).toBe("2025-11");
  expect(trends.months.at(-1)).toEqual({
    month: "2026-10",
    spentMinor: 700,
    everydayMinor: 400,
    bigMinor: 300,
    partial: true,
  });
  expect(trends.groups.map(({ group }) => group)).toEqual(["food", "rent"]);
  expect(trends.groups[0]).toMatchObject({ amountMinor: 400, usualMinor: 0 });
  expect(trends.groups[0].months.slice(-4)).toEqual([100, 200, 300, 400]);
});

test("trends clamps to the earliest Transaction and returns null for signed-out and non-Owner users", async () => {
  const t = convexTest(schema, modules);
  const owner = t.withIdentity({ subject: "user_owner" });
  const args = { today: "2026-10-09" };
  expect(await owner.query(api.spending.trends, args)).toEqual({
    today: "2026-10-09",
    months: [],
    groups: [],
  });
  await seed(t, [transaction("Fictional cafe", 100, "2026-08-01T00:00:00+07:00")]);
  expect((await owner.query(api.spending.trends, args))!.months.map(({ month }) => month)).toEqual([
    "2026-08",
    "2026-09",
    "2026-10",
  ]);
  for (const client of [t, t.withIdentity({ subject: "user_intruder" })])
    expect(await client.query(api.spending.trends, args)).toBeNull();
  vi.stubEnv("OWNER_WORKOS_USER_ID", "");
  expect(await owner.query(api.spending.trends, args)).toBeNull();
});

test.each([
  ["2026-09-30", "2025-10", 500, 100],
  ["2026-10-01", "2025-11", 0, 200],
  ["2026-10-02", "2025-11", 0, 500],
] as const)(
  "trends follows the passed date %s for its window and cutoff",
  async (today, firstMonth, firstAmount, currentAmount) => {
    const t = setup();
    await seed(t, [
      transaction("Fictional cafe", 999, "2024-01-01T00:00:00+07:00"),
      transaction("Fictional cafe", 500, "2025-10-01T00:00:00+07:00"),
      transaction("Fictional cafe", 100, "2026-09-30T23:59:59.999+07:00"),
      transaction("Fictional cafe", 200, "2026-10-01T23:59:59.999+07:00"),
      transaction("Fictional cafe", 300, "2026-10-02T00:00:00+07:00"),
      transaction("Fictional cafe", 400, "2026-10-03T00:00:00+07:00"),
    ]);
    const trends = (await t.query(api.spending.trends, { today }))!;
    expect(trends.today).toBe(today);
    expect(trends.months).toHaveLength(12);
    expect(trends.months[0]).toMatchObject({ month: firstMonth, spentMinor: firstAmount });
    expect(trends.months.at(-1)).toMatchObject({
      month: today.slice(0, 7),
      spentMinor: currentAmount,
      everydayMinor: currentAmount,
      bigMinor: 0,
      partial: true,
    });
    expect(trends.groups[0].amountMinor).toBe(currentAmount);
  },
);

test.each([
  "not-a-date",
  "2026-1-09",
  "2026-10-9",
  "2026-10-09T00:00:00+07:00",
  "2026-10-09\n",
  "2026-00-09",
  "2026-13-09",
  "2026-10-00",
  "2026-10-32",
  "2026-04-31",
  "2026-02-29",
])("trends rejects an invalid today: %j", async (today) => {
  await expect(setup().query(api.spending.trends, { today })).rejects.toThrow(
    "Use a valid date in YYYY-MM-DD form.",
  );
});

test("trends accepts a leap day", async () => {
  expect(await setup().query(api.spending.trends, { today: "2024-02-29" })).toEqual({
    today: "2024-02-29",
    months: [],
    groups: [],
  });
});

test.each(["receipt first", "card first"])(
  "month adds Grab trips when the %s arrives",
  async (order) => {
    const t = setup();
    const ride = grabFixtures[0];
    const tip = grabFixtures[2];
    const tipEmail = {
      ...tip.email,
      html: tip.email.html.replace(tip.receipt.bookingCode, ride.receipt.bookingCode),
    };
    const cardEmail = (amount: string, suffix: string) => ({
      ...klikbcaPurchaseEmail,
      gmailMessageId: `fictional-grab-card-${suffix}`,
      html: klikbcaPurchaseEmail.html
        .replace(
          klikbcaPurchaseTransaction.counterparty.replace("&", "&amp;"),
          `gRaB* ${ride.receipt.bookingCode}`,
        )
        .replace("03-09-2025 08:09:10", `02-10-2026 12:${suffix === "ride" ? "30" : "45"}:00`)
        .replace(/42\.750/g, amount),
    });
    const cardEmails = [cardEmail("12.000", "ride"), cardEmail("10.000", "tip")];
    const receive = async (emails: (typeof ride.email)[]) => {
      for (const email of emails) await t.mutation(internal.inboundEmails.receive, { email });
    };
    const args = { month: "2026-10", throughDay: 2 };
    await t.mutation(api.spending.setPayeeGroup, {
      counterparty: `Grab* ${ride.receipt.bookingCode}`,
      group: "transport",
    });
    if (order === "receipt first") {
      await receive([ride.email, tipEmail]);
      expect((await t.query(api.spending.month, args))!.transactions).toEqual([]);
      await receive(cardEmails);
    } else {
      await receive(cardEmails);
      const before = (await t.query(api.spending.month, args))!;
      expect(before.transactions).toHaveLength(2);
      expect(before.transactions.every((row) => !("trip" in row))).toBe(true);
      await receive([ride.email, tipEmail]);
      const after = (await t.query(api.spending.month, args))!;
      expect({ ...after, transactions: [] }).toEqual({ ...before, transactions: [] });
    }
    const month = (await t.query(api.spending.month, args))!;
    expect(month.transactions).toHaveLength(2);
    expect(month.spentMinor).toBe(2_200_000);
    expect(month.groups).toEqual([{ group: "transport", amountMinor: 2_200_000, count: 2 }]);
    for (const row of month.transactions) {
      expect(row).toMatchObject({
        counterparty: `gRaB* ${ride.receipt.bookingCode}`,
        group: "transport",
        trip: {
          kind: row.amountMinor === ride.receipt.amountMinor ? "ride" : "tip",
          from: ride.receipt.from,
          to: ride.receipt.to,
        },
      });
    }
    expect(await t.run((ctx) => ctx.db.query("transactions").collect())).toHaveLength(2);
    expect(await t.run((ctx) => ctx.db.query("payees").collect())).toMatchObject([
      { name: "GRAB", group: "transport" },
    ]);
  },
);

test("month gives Grab credits a trip and keeps unmatched and non-Grab rows unchanged", async () => {
  const t = setup();
  const ride = grabFixtures[0];
  await t.mutation(internal.inboundEmails.receive, { email: ride.email });
  const seeded = await seed(t, [
    transaction(`Grab* ${ride.receipt.bookingCode}`, ride.receipt.amountMinor, undefined, {
      direction: "credit",
    }),
    transaction("Grab* A-FICT26NOEMAIL0", 123_000),
    transaction("Fictional shop", 456_000),
  ]);
  const month = (await t.query(api.spending.month, { month: "2026-10", throughDay: 2 }))!;
  expect(month.transactions.find((row) => row._id === seeded[0]._id)).toMatchObject({
    direction: "credit",
    trip: { kind: "ride", from: ride.receipt.from, to: ride.receipt.to },
  });
  for (const { _id } of seeded.slice(1))
    expect(month.transactions.find((row) => row._id === _id)).not.toHaveProperty("trip");
  for (const client of [
    convexTest(schema, modules),
    t.withIdentity({ subject: "user_intruder" }),
  ]) {
    expect(await client.query(api.spending.month, { month: "2026-10" })).toBeNull();
  }
});

test("ending a Repeating Payment hides it from month and a later matching debit brings it back", async () => {
  const t = setup();
  await seed(t, [
    transaction("Fictional rent", 100, "2026-08-07T12:00:00+07:00"),
    transaction("Fictional rent", 100, "2026-09-07T12:00:00+07:00"),
  ]);
  await t.mutation(api.spending.setPayeeGroup, { counterparty: "Fictional rent", group: "rent" });
  const args = { month: "2026-10", throughDay: 2 };
  const before = (await t.query(api.spending.month, args))!;
  expect(before.repeating).toHaveLength(1);
  const { counterparty, currency, lastPaidAt } = before.repeating[0];
  await t.mutation(api.spending.endRepeatingPayment, { counterparty, currency, lastPaidAt });
  expect(await t.query(api.spending.month, args)).toEqual({ ...before, repeating: [] });

  await seed(t, [transaction("Fictional rent", 100, "2026-10-07T12:00:00+07:00")]);
  expect((await t.query(api.spending.month, { ...args, throughDay: 7 }))!.repeating).toMatchObject([
    { name: "FICTIONAL RENT", lastPaidAt: at("2026-10-07T12:00:00+07:00") },
  ]);
});

test("ending twice keeps one row and retains the greatest lastPaidAt", async () => {
  const t = setup();
  const earlier = at("2026-09-07T12:00:00+07:00");
  const later = at("2026-10-07T12:00:00+07:00");
  const end = (lastPaidAt: number) =>
    t.mutation(api.spending.endRepeatingPayment, {
      counterparty: "Fictional rent",
      currency: "IDR",
      lastPaidAt,
    });
  await end(earlier);
  const first = await t.run((ctx) => ctx.db.query("repeatingPaymentEnds").collect());
  expect(first).toHaveLength(1);
  await end(earlier);
  expect(await t.run((ctx) => ctx.db.query("repeatingPaymentEnds").collect())).toEqual(first);
  await end(later);
  await end(earlier);
  expect(await t.run((ctx) => ctx.db.query("repeatingPaymentEnds").collect())).toEqual([
    { ...first[0], lastPaidAt: later },
  ]);
});

test.each([
  [" \tFictional\n  rent\r\n ", "FICTIONAL RENT", "Fictional rent"],
  [" gRaB* A-FAKE1234CODE ", "GRAB", "Grab* FAKE5678"],
])("ending normalizes counterparty %j with payeeKey", async (counterparty, name, debitName) => {
  const t = setup();
  const lastPaidAt = at("2026-09-07T12:00:00+07:00");
  await seed(t, [
    transaction(debitName, 100, "2026-08-07T12:00:00+07:00"),
    transaction(debitName, 100, "2026-09-07T12:00:00+07:00"),
  ]);
  const args = { month: "2026-10", throughDay: 2 };
  expect((await t.query(api.spending.month, args))!.repeating).toHaveLength(1);
  await t.mutation(api.spending.endRepeatingPayment, { counterparty, currency: "IDR", lastPaidAt });
  expect(
    await t.run(async (ctx) =>
      (await ctx.db.query("repeatingPaymentEnds").collect()).map(
        ({ name, currency, lastPaidAt }) => ({
          name,
          currency,
          lastPaidAt,
        }),
      ),
    ),
  ).toEqual([{ name, currency: "IDR", lastPaidAt }]);
  expect((await t.query(api.spending.month, args))!.repeating).toEqual([]);
});

test("ending one currency leaves another currency's Repeating Payment visible", async () => {
  const t = setup();
  await seed(
    t,
    ["IDR", "USD"].flatMap((currency) => [
      transaction("Fictional rent", 100, "2026-08-07T12:00:00+07:00", { currency }),
      transaction("Fictional rent", 100, "2026-09-07T12:00:00+07:00", { currency }),
    ]),
  );
  const args = { month: "2026-10", throughDay: 2 };
  expect((await t.query(api.spending.month, args))!.repeating).toHaveLength(2);
  await t.mutation(api.spending.endRepeatingPayment, {
    counterparty: "Fictional rent",
    currency: "IDR",
    lastPaidAt: at("2026-09-07T12:00:00+07:00"),
  });
  expect((await t.query(api.spending.month, args))!.repeating).toMatchObject([{ currency: "USD" }]);
});

test("only the Owner can end a Repeating Payment", async () => {
  const t = convexTest(schema, modules);
  const args = { counterparty: "Fictional rent", currency: "IDR", lastPaidAt: 1 };
  for (const client of [t, t.withIdentity({ subject: "user_intruder" })]) {
    await expect(client.mutation(api.spending.endRepeatingPayment, args)).rejects.toThrow(
      "Only the Owner",
    );
  }
  expect(await t.run((ctx) => ctx.db.query("repeatingPaymentEnds").collect())).toEqual([]);
  const owner = t.withIdentity({ subject: "user_owner" });
  await owner.mutation(api.spending.endRepeatingPayment, args);
  const rows = await t.run((ctx) => ctx.db.query("repeatingPaymentEnds").collect());
  vi.stubEnv("OWNER_WORKOS_USER_ID", "");
  await expect(
    owner.mutation(api.spending.endRepeatingPayment, { ...args, lastPaidAt: 2 }),
  ).rejects.toThrow("Only the Owner");
  expect(await t.run((ctx) => ctx.db.query("repeatingPaymentEnds").collect())).toEqual(rows);
});

test.each(["", "idr", "US", "USDD", " IDR", "IDR\n"])(
  "ending rejects malformed currency %j",
  async (currency) => {
    const t = setup();
    await expect(
      t.mutation(api.spending.endRepeatingPayment, {
        counterparty: "Fictional rent",
        currency,
        lastPaidAt: 1,
      }),
    ).rejects.toThrow("three-letter currency code");
    expect(await t.run((ctx) => ctx.db.query("repeatingPaymentEnds").collect())).toEqual([]);
  },
);

test.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER, 8.64e15 + 1])(
  "ending rejects malformed lastPaidAt %s",
  async (lastPaidAt) => {
    const t = setup();
    await expect(
      t.mutation(api.spending.endRepeatingPayment, {
        counterparty: "Fictional rent",
        currency: "IDR",
        lastPaidAt,
      }),
    ).rejects.toThrow("valid lastPaidAt timestamp");
    expect(await t.run((ctx) => ctx.db.query("repeatingPaymentEnds").collect())).toEqual([]);
  },
);

test("month returns Repeating Payments at throughDay and matching Pace summaries for current and past months", async () => {
  const t = setup();
  await seed(t, [
    ...["06", "07", "08", "09"].map((month) =>
      transaction("Fictional rent", 100, `2026-${month}-07T12:00:00+07:00`),
    ),
    transaction("Fictional rent", 200, "2026-10-10T12:00:00+07:00"),
  ]);
  await t.mutation(api.spending.setPayeeGroup, { counterparty: "Fictional rent", group: "rent" });
  const current = (await t.query(api.spending.month, { month: "2026-10", throughDay: 2 }))!;
  expect(current.repeating).toEqual([
    {
      name: "FICTIONAL RENT",
      counterparty: "Fictional rent",
      group: "rent",
      currency: "IDR",
      amountMinor: 100,
      lastPaidAt: at("2026-09-07T12:00:00+07:00"),
      nextDate: "2026-10-07",
    },
  ]);
  expect(current.pace.everydayMinor).toEqual([0, 0]);
  expect(current.normalMinor).toBe(0);
  expect(current.normalMinor).toBe(current.pace.normalMinor?.[1]);
  expect(
    (await t.query(api.spending.month, { month: "2026-10", throughDay: 10 }))!.repeating,
  ).toEqual([]);

  const past = (await t.query(api.spending.month, { month: "2026-09" }))!;
  expect(past.pace.everydayMinor).toHaveLength(30);
  expect(past.spentMinor).toBe(100);
  expect(past.everydayMinor).toBe(past.pace.everydayMinor[29]);
  expect(past.bigMinor).toBe(100);
  expect(past.normalMinor).toBe(0);
  expect(past.normalMinor).toBe(past.pace.normalMinor?.[29]);
});

test("the existing Owner gate protects Pace and a nonempty Repeating Payment list", async () => {
  const t = convexTest(schema, modules);
  const owner = t.withIdentity({ subject: "user_owner" });
  await seed(t, [
    transaction("Fictional service", 100, "2026-08-07T12:00:00+07:00"),
    transaction("Fictional service", 100, "2026-09-07T12:00:00+07:00"),
  ]);
  const args = { month: "2026-10", throughDay: 2 };
  expect((await owner.query(api.spending.month, args))!.repeating).toHaveLength(1);
  expect((await owner.query(api.spending.month, args))!.pace.everydayMinor).toEqual([0, 0]);
  for (const client of [t.withIdentity({ subject: "user_intruder" }), t]) {
    expect(await client.query(api.spending.month, args)).toBeNull();
  }
  vi.stubEnv("OWNER_WORKOS_USER_ID", "");
  expect(await owner.query(api.spending.month, args)).toBeNull();
});

test("an empty record has no earliest month, groups, or normal amount", async () => {
  expect(await setup().query(api.spending.month, { month: "2026-10" })).toEqual({
    spentMinor: 0,
    everydayMinor: 0,
    bigMinor: 0,
    normalMinor: null,
    pace: { everydayMinor: Array(31).fill(0), normalMinor: null },
    repeating: [],
    suggestions: [],
    against: [],
    groups: [],
    transactions: [],
    ungroupedPayees: 0,
    earliestMonth: null,
  });
});

test("Jakarta boundaries include local midnight and exclude the next month's midnight", async () => {
  const t = setup();
  const rows = await seed(t, [
    transaction("Fictional boundary", 10, "2026-09-30T16:59:59.999Z"),
    transaction("Fictional boundary", 20, "2026-09-30T17:00:00Z"),
    transaction("Fictional boundary", 30, "2026-09-30T17:30:00Z"),
    transaction("Fictional boundary", 40, "2026-10-31T16:59:59.999Z"),
    transaction("Fictional boundary", 50, "2026-10-31T17:00:00Z"),
  ]);
  expect(await t.query(api.spending.month, { month: "2026-10" })).toEqual({
    spentMinor: 90,
    everydayMinor: 90,
    bigMinor: 0,
    normalMinor: null,
    pace: { everydayMinor: [...Array(30).fill(50), 90], normalMinor: null },
    repeating: [],
    suggestions: [],
    against: [{ group: null, amountMinor: 90, usualMinor: null }],
    groups: [{ group: null, amountMinor: 90, count: 3 }],
    transactions: [rows[3], rows[2], rows[1]].map((row) => ({ ...row, big: false, group: null })),
    ungroupedPayees: 1,
    earliestMonth: "2026-09",
  });
  expect(await t.query(api.spending.month, { month: "2026-10", throughDay: 1 })).toEqual({
    spentMinor: 50,
    everydayMinor: 50,
    bigMinor: 0,
    normalMinor: null,
    pace: { everydayMinor: [50], normalMinor: null },
    repeating: [],
    suggestions: [],
    against: [{ group: null, amountMinor: 50, usualMinor: null }],
    groups: [{ group: null, amountMinor: 50, count: 2 }],
    transactions: [rows[2], rows[1]].map((row) => ({ ...row, big: false, group: null })),
    ungroupedPayees: 1,
    earliestMonth: "2026-09",
  });
});

test("Spent nets refunds, excludes own, keeps foreign rows and counts distinct ungrouped Payees", async () => {
  const t = setup();
  const rows = await seed(t, [
    transaction("Fictional cafe", 800, "2026-10-01T01:00:00+07:00"),
    transaction(" fictional   CAFE ", 100, "2026-10-01T02:00:00+07:00", { direction: "credit" }),
    transaction("Fictional account", 5000, "2026-10-01T03:00:00+07:00"),
    transaction("Fictional account", 1000, "2026-10-01T04:00:00+07:00", { direction: "credit" }),
    transaction("Fictional market", 200, "2026-10-01T05:00:00+07:00"),
    transaction("Fictional market", 9000, "2026-10-01T06:00:00+07:00", { currency: "USD" }),
    transaction("Fictional stranger", 10000, "2026-10-01T07:00:00+07:00"),
    transaction(" fictional   STRANGER ", 300, "2026-10-01T08:00:00+07:00", {
      direction: "credit",
    }),
    transaction("Fictional overseas", 99999, "2026-10-01T09:00:00+07:00", {
      currency: "EUR",
      direction: "credit",
    }),
  ]);
  for (const [counterparty, group] of [
    ["Fictional cafe", "food"],
    ["Fictional account", "own"],
    ["Fictional market", "groceries"],
  ] as const)
    await t.mutation(api.spending.setPayeeGroup, { counterparty, group });
  const assigned = [
    "food",
    "food",
    "own",
    "own",
    "groceries",
    "groceries",
    null,
    null,
    null,
  ] as const;
  expect(await t.query(api.spending.month, { month: "2026-10", throughDay: 1 })).toEqual({
    spentMinor: 10600,
    everydayMinor: 10600,
    bigMinor: 0,
    normalMinor: null,
    pace: { everydayMinor: [10600], normalMinor: null },
    repeating: [],
    suggestions: [],
    against: [
      { group: "food", amountMinor: 700, usualMinor: null },
      { group: "groceries", amountMinor: 200, usualMinor: null },
      { group: null, amountMinor: 9700, usualMinor: null },
    ],
    groups: [
      { group: "own", amountMinor: 4000, count: 2 },
      { group: "food", amountMinor: 700, count: 2 },
      { group: "groceries", amountMinor: 200, count: 2 },
      { group: null, amountMinor: 9700, count: 3 },
    ],
    transactions: rows
      .map((row, index) => ({ ...row, big: false, group: assigned[index] }))
      .reverse(),
    ungroupedPayees: 2,
    earliestMonth: "2026-10",
  });
});

test("the derived validator accepts every Group in table order and rejects another id", async () => {
  const t = setup();
  for (const { id } of groups)
    await t.mutation(api.spending.setPayeeGroup, { counterparty: `Fictional ${id}`, group: id });
  expect(
    await t.run(async (ctx) =>
      (await ctx.db.query("payees").collect()).map(({ name, group }) => ({ name, group })),
    ),
  ).toEqual(groups.map(({ id }) => ({ name: payeeKey(`Fictional ${id}`), group: id })));
  await expect(
    t.mutation(api.spending.setPayeeGroup, {
      counterparty: "Fictional invalid",
      group: "invalid" as never,
    }),
  ).rejects.toThrow();
});

test.each([
  [" \tFictional\n  shop\r\n ", "Fictional shop", "FICTIONAL SHOP"],
  ["Grab* A-FAKE1234CODE", "Grab", "GRAB"],
  ["GRAB* FAKE5678", "Grab", "GRAB"],
  [" grab*A-x ", "Grab", "GRAB"],
  ["GRABBIT CAFE", "GRABBIT CAFE", "GRABBIT CAFE"],
  ["GRAB FOOD STALL", "GRAB FOOD STALL", "GRAB FOOD STALL"],
  ["XGRAB* FAKE1234", "XGRAB* FAKE1234", "XGRAB* FAKE1234"],
  ["Fictional GRAB* FAKE1234", "Fictional GRAB* FAKE1234", "FICTIONAL GRAB* FAKE1234"],
])("merchantName and payeeKey normalize %j", (counterparty, name, key) => {
  expect(merchantName(counterparty)).toBe(name);
  expect(payeeKey(counterparty)).toBe(key);
});

test.each(["Grab* A-FAKE1234CODE", "GRAB* FAKE5678"])(
  "Grab booking codes share one Payee and Group when set through %s",
  async (counterparty) => {
    const t = setup();
    const rows = await seed(t, [
      transaction("Grab* A-FAKE1234CODE", 100),
      transaction("GRAB* FAKE5678", 200),
    ]);
    expect(await t.query(api.spending.month, { month: "2026-10" })).toMatchObject({
      ungroupedPayees: 1,
      transactions: rows.map((row) => ({ ...row, big: false, group: null })),
    });

    await t.mutation(api.spending.setPayeeGroup, { counterparty, group: "food" });
    expect(await t.query(api.spending.month, { month: "2026-10" })).toMatchObject({
      ungroupedPayees: 0,
      groups: [{ group: "food", amountMinor: 300, count: 2 }],
      transactions: rows.map((row) => ({ ...row, group: "food" })),
    });
    expect(
      await t.run(async (ctx) =>
        (await ctx.db.query("payees").collect()).map(({ name, group }) => ({ name, group })),
      ),
    ).toEqual([{ name: "GRAB", group: "food" }]);

    const future = await seed(t, [transaction("gRaB*  A-FAKEFUTURE", 300)]);
    expect(await t.query(api.spending.month, { month: "2026-10" })).toMatchObject({
      ungroupedPayees: 0,
      groups: [{ group: "food", amountMinor: 600, count: 3 }],
      transactions: [...rows, ...future].map((row) => ({ ...row, group: "food" })),
    });
  },
);

test("setting a Group upserts one key, changes all matching Transactions, and null deletes it", async () => {
  const t = setup();
  const rows = await seed(t, [transaction("  Grab  ", 100), transaction("GRAB", 200)]);
  await t.mutation(api.spending.setPayeeGroup, { counterparty: "  Grab  ", group: "food" });
  await t.mutation(api.spending.setPayeeGroup, { counterparty: "GRAB", group: "own" });
  const payees = () =>
    t.run(async (ctx) =>
      (await ctx.db.query("payees").collect()).map(({ name, group }) => ({ name, group })),
    );
  expect(await payees()).toEqual([{ name: "GRAB", group: "own" }]);
  const own = await t.query(api.spending.month, { month: "2026-10" });
  expect(own).toEqual({
    spentMinor: 0,
    everydayMinor: 0,
    bigMinor: 0,
    normalMinor: null,
    pace: { everydayMinor: Array(31).fill(0), normalMinor: null },
    repeating: [],
    suggestions: [],
    against: [],
    groups: [{ group: "own", amountMinor: 300, count: 2 }],
    transactions: rows.map((row) => ({ ...row, big: false, group: "own" })),
    ungroupedPayees: 0,
    earliestMonth: "2026-10",
  });
  await t.mutation(api.spending.setPayeeGroup, { counterparty: " grab ", group: null });
  expect(await payees()).toEqual([]);
  expect(await t.query(api.spending.month, { month: "2026-10" })).toEqual({
    ...own,
    against: [{ group: null, amountMinor: 300, usualMinor: null }],
    suggestions: [{ name: "GRAB", group: "transport" }],
    spentMinor: 300,
    everydayMinor: 300,
    bigMinor: 0,
    pace: { everydayMinor: [0, ...Array(30).fill(300)], normalMinor: null },
    groups: [{ group: null, amountMinor: 300, count: 2 }],
    transactions: own!.transactions.map((row) => ({ ...row, big: false, group: null })),
    ungroupedPayees: 1,
  });
  await t.mutation(api.spending.setPayeeGroup, { counterparty: "GRAB", group: null });
  expect(await payees()).toEqual([]);
});

test("whole-month normal uses only the preceding six months, skips empty months and rounds an even median", async () => {
  const t = setup();
  await seed(t, [
    transaction("Fictional history", 9000, "2026-03-01T12:00:00+07:00"),
    ...[
      ["04", 100],
      ["05", 201],
      ["07", 300],
      ["09", 400],
    ].map(([month, amount]) =>
      transaction("Fictional history", Number(amount), `2026-${month}-28T23:59:59.999+07:00`),
    ),
    transaction("Fictional history", 9999),
    transaction("Fictional history", 9999, "2026-11-01T00:00:00+07:00"),
  ]);
  expect((await t.query(api.spending.month, { month: "2026-10" }))!.normalMinor).toBe(251);
  expect(
    (await t.query(api.spending.month, { month: "2026-10", throughDay: 2 }))!.normalMinor,
  ).toBe(0);
});

test("normal through a day includes its final millisecond and uses the same spending rules", async () => {
  const t = setup();
  for (const [month, amount] of [
    ["07", 100],
    ["08", 200],
    ["09", 300],
  ] as const) {
    await seed(t, [
      transaction("Fictional history", amount, `2026-${month}-02T23:59:59.999+07:00`),
      transaction("Fictional refund", 50, `2026-${month}-02T01:00:00+07:00`, {
        direction: "credit",
      }),
      transaction("Fictional history", 1000, `2026-${month}-03T00:00:00+07:00`),
      transaction("Fictional foreign", 5000, `2026-${month}-01T00:00:00+07:00`, {
        currency: "USD",
      }),
      transaction("Fictional account", 10000, `2026-${month}-01T00:00:00+07:00`),
    ]);
  }
  await t.mutation(api.spending.setPayeeGroup, { counterparty: "Fictional account", group: "own" });
  expect(
    (await t.query(api.spending.month, { month: "2026-10", throughDay: 2 }))!.normalMinor,
  ).toBe(150);
  expect((await t.query(api.spending.month, { month: "2026-10" }))!.normalMinor).toBe(1150);
  await t.mutation(api.spending.setPayeeGroup, { counterparty: "Fictional history", group: "own" });
  expect((await t.query(api.spending.month, { month: "2026-10" }))!.normalMinor).toBe(-50);
});

test("throughDay 31 caps February and 30-day months and crosses a year", async () => {
  const t = setup();
  await seed(t, [
    transaction("Fictional end", 100, "2025-12-31T23:59:59.999+07:00"),
    transaction("Fictional end", 200, "2026-01-31T23:59:59.999+07:00"),
    transaction("Fictional end", 300, "2026-02-28T23:59:59.999+07:00"),
    transaction("Fictional end", 400, "2026-03-31T23:59:59.999+07:00"),
    transaction("Fictional end", 500, "2026-04-30T23:59:59.999+07:00"),
    transaction("Fictional end", 600, "2026-05-31T23:59:59.999+07:00"),
    transaction("Fictional end", 9999, "2026-06-01T00:00:00+07:00"),
  ]);
  expect(
    (await t.query(api.spending.month, { month: "2026-06", throughDay: 31 }))!.normalMinor,
  ).toBe(350);
  expect(
    (await t.query(api.spending.month, { month: "2026-06", throughDay: 1 }))!.normalMinor,
  ).toBe(0);
});

test("fewer than three months gives null; a foreign-only month still counts as a month with Transactions", async () => {
  const t = setup();
  await seed(t, [
    transaction("Fictional history", 100, "2026-07-01T00:00:00+07:00"),
    transaction("Fictional history", 300, "2026-08-01T00:00:00+07:00"),
  ]);
  expect((await t.query(api.spending.month, { month: "2026-10" }))!.normalMinor).toBeNull();
  expect(
    (await t.query(api.spending.month, { month: "2026-10", throughDay: 2 }))!.normalMinor,
  ).toBeNull();
  await seed(t, [
    transaction("Fictional foreign", 9000, "2026-09-20T00:00:00+07:00", { currency: "USD" }),
  ]);
  expect((await t.query(api.spending.month, { month: "2026-10" }))!.normalMinor).toBe(100);
});

test.each(["2026-00", "2026-13", "2026-1", "26-10", "2026-10-01", " 2026-10", "2026-10\n", "bad"])(
  "rejects malformed month %s",
  async (month) => {
    await expect(setup().query(api.spending.month, { month })).rejects.toThrow("YYYY-MM");
  },
);
test.each([0, 32, -1, 1.5, NaN, Infinity])("rejects malformed day %s", async (throughDay) => {
  await expect(setup().query(api.spending.month, { month: "2026-10", throughDay })).rejects.toThrow(
    "day from 1 to 31",
  );
});

test("Against reads all six prior months; any shorter window changes the median", async () => {
  const t = setup();
  await seed(t, [
    transaction("Fictional cafe", 99999, "2026-03-09T12:00:00+07:00"),
    ...["04", "05", "06", "07", "08", "09"].map((month, index) =>
      transaction("Fictional cafe", (index + 1) * 100, `2026-${month}-09T23:59:59.999+07:00`),
    ),
    transaction("Fictional cafe", 700, "2026-10-09T23:59:59.999+07:00"),
    transaction("Fictional cafe", 99999, "2026-10-10T00:00:00+07:00"),
  ]);
  await t.mutation(api.spending.setPayeeGroup, { counterparty: "Fictional cafe", group: "food" });
  const current = await t.query(api.spending.month, { month: "2026-10", throughDay: 9 });
  expect(current?.against).toEqual([{ group: "food", amountMinor: 700, usualMinor: 350 }]);
});
