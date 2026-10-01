import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { registry, type Parser } from "../convex/parsers";

const modules = import.meta.glob("../convex/**/*.{ts,js}");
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
    transactions: await ctx.db.query("transactions").collect(),
  }));

beforeEach(() => {
  vi.stubEnv("INBOUND_EMAIL_SECRET", "test-placeholder");
  vi.stubEnv("OWNER_WORKOS_USER_ID", "user_owner");
});
afterEach(() => {
  registry.splice(0);
  vi.unstubAllEnvs();
});

describe("Parser outcomes", () => {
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

describe("every public query enforces the Owner gate", () => {
  test.each(["unauthenticated", "non-owner", "owner"])(
    "public queries return only Owner data: %s",
    async (caller) => {
      const t = convexTest(schema, modules);
      const seeded = await t.run(async (ctx) => {
        const emailId = await ctx.db.insert("inboundEmails", {
          ...email,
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
      expect(await client.query(api.transactions.recent)).toEqual(
        owner ? [seeded.transaction] : [],
      );
      expect(await client.query(api.inboundEmails.recent)).toEqual(owner ? [seeded.email] : []);
      expect(await client.query(api.inboundEmails.latestReceivedAt)).toBe(
        owner ? email.receivedAt : null,
      );
      expect(await client.query(api.owner.get)).toEqual(owner ? { isOwner: true } : null);
    },
  );
});
