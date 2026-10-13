import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { bcaParser } from "../convex/bca";
import { appleParser } from "../convex/apple";
import { grabParser } from "../convex/grab";
import { slimHtml } from "../convex/emailBody";
import schema from "../convex/schema";
import { parseEmail, registry, type Parser } from "../convex/parsers";
import { daysInMonth } from "../convex/spendingRules";
import { bcaQrisEmail, bcaQrisTransaction } from "./fixtures/bca";
import { appleFixtures } from "./fixtures/apple";
import { grabFixtures } from "./fixtures/grab";

const modules = import.meta.glob("../convex/**/*.{ts,js}");
const originalRegistry = [...registry];
const email = {
  gmailMessageId: "gmail-test-1",
  from: "Bank <notification@example.com>",
  subject: "Payment notification",
  receivedAt: 1_790_000_000_000,
  text: "Test email; no bank template.",
};
const transaction = {
  amountMinor: 12345,
  currency: "USD",
  direction: "debit" as const,
  counterparty: "Test shop",
  occurredAt: email.receivedAt,
};
const request = (body = JSON.stringify(email)): RequestInit => ({
  method: "POST",
  headers: { Authorization: "Bearer test-placeholder" },
  body,
});
const rows = (t: TestConvex<typeof schema>) =>
  t.run(async (ctx) => ({
    emails: await ctx.db.query("inboundEmails").collect(),
    bodies: await ctx.db.query("emailBodies").collect(),
    transactions: await ctx.db.query("transactions").collect(),
  }));

beforeEach(() => {
  registry.splice(0);
  vi.stubEnv("INBOUND_EMAIL_SECRET", "test-placeholder");
  vi.stubEnv("OWNER_WORKOS_USER_ID", "user_owner");
});
afterEach(() => {
  registry.splice(0, registry.length, ...originalRegistry);
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("Parser outcomes", () => {
  test("a Transaction output discriminator stays outside stored fields", async () => {
    registry.push({
      id: "transaction-output",
      matchesSender: () => true,
      parse: () => ({ type: "transaction", ...transaction }),
    });
    const t = convexTest(schema, modules);
    await t.mutation(internal.inboundEmails.receive, { email });
    const stored = await rows(t);
    expect(stored.transactions).toHaveLength(1);
    expect(stored.transactions[0]).toMatchObject(transaction);
    expect(stored.transactions[0]).not.toHaveProperty("type");
  });

  test.each(["receive", "reparse"])(
    "%s stores one Grab Receipt per Inbound Email and skips completed receipts",
    async (path) => {
      const t = convexTest(schema, modules);
      const fixture = grabFixtures[0];
      if (path === "receive") registry.push(grabParser);
      await t.mutation(internal.inboundEmails.receive, { email: fixture.email });
      // Gmail retries must not create another email, body, or receipt.
      await t.mutation(internal.inboundEmails.receive, { email: fixture.email });
      if (path === "reparse") {
        expect((await rows(t)).emails[0].parse).toEqual({ status: "unrecognized" });
        registry.push(grabParser);
        await t.mutation(internal.inboundEmails.reparse, {});
      }
      const stored = await rows(t);
      const receipts = await t.run((ctx) => ctx.db.query("grabReceipts").collect());
      expect(stored.emails).toHaveLength(1);
      expect(stored.bodies).toHaveLength(1);
      expect(stored.transactions).toEqual([]);
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({ ...fixture.receipt, emailId: stored.emails[0]._id });
      expect(stored.emails[0].parse).toEqual({
        status: "grabReceipt",
        grabReceiptId: receipts[0]._id,
      });
      const parse = vi.spyOn(grabParser, "parse");
      try {
        await t.mutation(internal.inboundEmails.reparse, {});
        expect(parse).not.toHaveBeenCalled();
      } finally {
        parse.mockRestore();
      }
      expect(await rows(t)).toEqual(stored);
      expect(await t.run((ctx) => ctx.db.query("grabReceipts").collect())).toEqual(receipts);
    },
  );

  test("copies of a Grab receipt keep one receipt per email and create no Transactions", async () => {
    registry.push(grabParser);
    const t = convexTest(schema, modules);
    const fixture = grabFixtures[0];
    for (const gmailMessageId of ["fictional-grab-copy-1", "fictional-grab-copy-2"]) {
      await t.mutation(internal.inboundEmails.receive, {
        email: { ...fixture.email, gmailMessageId },
      });
    }
    const stored = await rows(t);
    const receipts = await t.run((ctx) => ctx.db.query("grabReceipts").collect());
    expect(stored.emails).toHaveLength(2);
    expect(receipts).toHaveLength(2);
    expect(stored.transactions).toEqual([]);
    for (const email of stored.emails) {
      expect(email.parse).toEqual({
        status: "grabReceipt",
        grabReceiptId: receipts.find((receipt) => receipt.emailId === email._id)!._id,
      });
    }
  });

  test.each(["receive", "reparse"])(
    "%s links copies of one Apple order to one Transaction",
    async (path) => {
      const t = convexTest(schema, modules);
      const fixture = appleFixtures[0];
      if (path === "receive") registry.push(appleParser);
      await t.mutation(internal.inboundEmails.receive, { email: fixture.email });
      await t.mutation(internal.inboundEmails.receive, {
        email: {
          ...fixture.email,
          gmailMessageId: "fictional-apple-second-copy",
          receivedAt: fixture.email.receivedAt + 60_000,
        },
      });
      if (path === "reparse") {
        expect((await rows(t)).transactions).toEqual([]);
        registry.push(appleParser);
        await t.mutation(internal.inboundEmails.reparse, {});
      }
      const parsed = await rows(t);
      expect(parsed.emails).toHaveLength(2);
      expect(parsed.bodies).toHaveLength(2);
      expect(parsed.transactions).toHaveLength(1);
      expect(parsed.transactions[0]).toMatchObject({
        ...fixture.transaction,
        emailId: parsed.emails[0]._id,
        parserId: "apple-receipt",
      });
      for (const email of parsed.emails) {
        expect(email.parse).toEqual({
          status: "parsed",
          transactionId: parsed.transactions[0]._id,
        });
      }
      await t.mutation(internal.inboundEmails.reparse, {});
      expect(await rows(t)).toEqual(parsed);
      // Retry a stored copy through applyParse as well as the parsed-status fast path.
      await t.run((ctx) =>
        ctx.db.patch(parsed.emails[1]._id, { parse: { status: "unrecognized" } }),
      );
      await t.mutation(internal.inboundEmails.reparse, {});
      expect(await rows(t)).toEqual(parsed);
    },
  );

  test("emails without a reference each create their own Transaction", async () => {
    registry.push({ id: "no-reference", matchesSender: () => true, parse: () => transaction });
    const t = convexTest(schema, modules);
    await t.mutation(internal.inboundEmails.receive, { email });
    await t.mutation(internal.inboundEmails.receive, {
      email: { ...email, gmailMessageId: "gmail-test-2" },
    });
    const result = await rows(t);
    expect(result.transactions).toHaveLength(2);
    for (const inbound of result.emails) {
      const own = result.transactions.find((transaction) => transaction.emailId === inbound._id)!;
      expect(own).not.toHaveProperty("reference");
      expect(inbound.parse).toEqual({ status: "parsed", transactionId: own._id });
    }
  });

  test.each(["", "  ", 123, null])(
    "an invalid reference %s fails Parser validation",
    (reference) => {
      registry.push({
        id: "invalid-reference",
        matchesSender: () => true,
        parse: () => ({ ...transaction, reference: reference as string }),
      });
      expect(parseEmail(email)).toEqual({
        status: "failed",
        reason: "Parser returned an invalid Transaction",
      });
    },
  );

  test("reparse reads a stored email once after a Parser is added", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.inboundEmails.receive, { email: bcaQrisEmail });
    const stored = await rows(t);
    expect(stored.emails[0].parse).toEqual({ status: "unrecognized" });
    expect(stored.emails[0]).not.toHaveProperty("text");
    expect(stored.emails[0]).not.toHaveProperty("html");
    expect(stored.bodies).toHaveLength(1);
    expect(stored.bodies[0]).toMatchObject({
      emailId: stored.emails[0]._id,
      html: slimHtml(bcaQrisEmail.html),
    });
    expect(stored.transactions).toEqual([]);

    registry.push(bcaParser);
    await t.mutation(internal.inboundEmails.reparse, {});
    const parsed = await rows(t);
    expect(parsed.transactions).toHaveLength(1);
    expect(parsed.transactions[0]).toMatchObject({
      ...bcaQrisTransaction,
      emailId: stored.emails[0]._id,
      parserId: bcaParser.id,
    });
    expect(parsed.emails[0].parse).toEqual({
      status: "parsed",
      transactionId: parsed.transactions[0]._id,
    });
    await t.mutation(internal.inboundEmails.reparse, {});
    expect(await rows(t)).toEqual(parsed);
  });

  test("reparse schedules the next page and retries failed emails", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      for (let index = 0; index < 26; index++) {
        const { html, ...row } = bcaQrisEmail;
        const emailId = await ctx.db.insert("inboundEmails", {
          ...row,
          gmailMessageId: `fictional-bca-page-${index}`,
          receivedAt: bcaQrisEmail.receivedAt + index,
          parse:
            index === 25 ? { status: "failed", reason: "Old Parser" } : { status: "unrecognized" },
        });
        await ctx.db.insert("emailBodies", { emailId, html: slimHtml(html) });
      }
    });
    registry.push(bcaParser);
    vi.useFakeTimers();
    await t.mutation(internal.inboundEmails.reparse, {});
    expect((await rows(t)).transactions).toHaveLength(25);
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
    const parsed = await rows(t);
    expect(parsed.transactions).toHaveLength(26);
    expect(parsed.emails.every((email) => email.parse.status === "parsed")).toBe(true);
    await t.mutation(internal.inboundEmails.reparse, {});
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
    expect(await rows(t)).toEqual(parsed);
  });

  test("a matching parser links one Transaction to its Inbound Email", async () => {
    const parser: Parser = {
      id: "test-parser",
      matchesSender: () => true,
      parse: () => transaction,
    };
    registry.push(parser);
    const t = convexTest(schema, modules);
    expect((await t.fetch("/inbound/email", request())).status).toBe(202);
    const result = await rows(t);
    expect(result.emails).toHaveLength(1);
    expect(result.emails[0]).not.toHaveProperty("text");
    expect(result.bodies).toHaveLength(1);
    expect(result.bodies[0]).toMatchObject({ emailId: result.emails[0]._id, text: email.text });
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0]).toMatchObject({
      ...transaction,
      parserId: parser.id,
      emailId: result.emails[0]._id,
    });
    expect(result.emails[0].parse).toEqual({
      status: "parsed",
      transactionId: result.transactions[0]._id,
    });
  });

  test("a parser exception records failed and its message", async () => {
    registry.push({
      id: "throws",
      matchesSender: () => true,
      parse: () => {
        throw new Error("Amount is missing");
      },
    });
    const t = convexTest(schema, modules);
    expect((await t.fetch("/inbound/email", request())).status).toBe(202);
    const result = await rows(t);
    expect(result.emails).toHaveLength(1);
    expect(result.emails[0].parse).toEqual({ status: "failed", reason: "Amount is missing" });
    expect(result.transactions).toEqual([]);
  });
});

describe("every public query and mutation enforces the Owner gate", () => {
  test("without an Owner id, the spending query returns null and grouping leaves an existing row intact", async () => {
    const t = convexTest(schema, modules).withIdentity({ subject: "user_owner" });
    const row = await t.run(async (ctx) => {
      const id = await ctx.db.insert("payees", { name: "FICTIONAL SHOP", group: "food" });
      return (await ctx.db.get(id))!;
    });
    vi.stubEnv("OWNER_WORKOS_USER_ID", "");
    expect(await t.query(api.spending.month, { month: "2026-10" })).toBeNull();
    await expect(
      t.mutation(api.spending.setPayeeGroup, { counterparty: "Fictional shop", group: null }),
    ).rejects.toThrow("Only the Owner");
    expect(await t.run((ctx) => ctx.db.query("payees").collect())).toEqual([row]);
  });
  test.each(["unauthenticated", "non-owner", "owner"])(
    "public queries and mutations allow only the Owner: %s",
    async (caller) => {
      const t = convexTest(schema, modules);
      const seeded = await t.run(async (ctx) => {
        const { text: _text, ...row } = email;
        const emailId = await ctx.db.insert("inboundEmails", {
          ...row,
          parse: { status: "unrecognized" },
        });
        const transactionId = await ctx.db.insert("transactions", {
          ...transaction,
          emailId,
          parserId: "fixture",
        });
        return { email: await ctx.db.get(emailId), transaction: await ctx.db.get(transactionId) };
      });
      const client =
        caller === "unauthenticated"
          ? t
          : t.withIdentity({
              subject: caller === "owner" ? "user_owner" : "user_intruder",
              issuer: "https://api.workos.com/",
              tokenIdentifier:
                caller === "owner" ? "issuer|other-token-identifier" : "issuer|user_owner",
            });
      const owner = caller === "owner";
      const month = new Date(transaction.occurredAt + 7 * 60 * 60 * 1000).toISOString().slice(0, 7);
      expect(await client.query(api.spending.month, { month })).toEqual(
        owner
          ? {
              against: [],
              spentMinor: 0,
              everydayMinor: 0,
              bigMinor: 0,
              normalMinor: null,
              pace: {
                everydayMinor: Array(daysInMonth(month)).fill(0),
                normalMinor: null,
              },
              repeating: [],
              suggestions: [],
              groups: [{ group: null, amountMinor: 0, count: 1 }],
              transactions: [{ ...seeded.transaction, group: null, big: false }],
              ungroupedPayees: 1,
              earliestMonth: month,
            }
          : null,
      );
      const trends = await client.query(api.spending.trends, { today: `${month}-01` });
      const payee = await client.query(api.spending.payee, {
        name: "TEST SHOP",
        today: `${month}-01`,
      });
      if (owner) expect(payee).not.toBeNull();
      else expect(payee).toBeNull();
      if (owner) expect(trends).not.toBeNull();
      else expect(trends).toBeNull();
      const change = () =>
        client.mutation(api.spending.setPayeeGroup, { counterparty: "Test shop", group: "food" });
      const end = () =>
        client.mutation(api.spending.endRepeatingPayment, {
          counterparty: transaction.counterparty,
          currency: transaction.currency,
          lastPaidAt: transaction.occurredAt,
        });
      if (owner) {
        await change();
        await end();
        expect(await t.run((ctx) => ctx.db.query("repeatingPaymentEnds").collect())).toMatchObject([
          { name: "TEST SHOP", currency: transaction.currency, lastPaidAt: transaction.occurredAt },
        ]);
        expect(
          await t.run(async (ctx) =>
            (await ctx.db.query("payees").collect()).map(({ name, group }) => ({ name, group })),
          ),
        ).toEqual([{ name: "TEST SHOP", group: "food" }]);
      } else {
        await expect(change()).rejects.toThrow("Only the Owner");
        await expect(end()).rejects.toThrow("Only the Owner");
        expect(await t.run((ctx) => ctx.db.query("payees").collect())).toEqual([]);
        expect(await t.run((ctx) => ctx.db.query("repeatingPaymentEnds").collect())).toEqual([]);
      }
      expect(await client.query(api.inboundEmails.recent)).toEqual(owner ? [seeded.email] : []);
      expect(await client.query(api.inboundEmails.latestReceivedAt)).toBe(
        owner ? email.receivedAt : null,
      );
      expect(await client.query(api.owner.get)).toEqual(owner ? { isOwner: true } : null);
    },
  );
});
