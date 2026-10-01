import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { bcaParser } from "../convex/bca";
import { slimHtml } from "../convex/emailBody";
import schema from "../convex/schema";
import { registry, type Parser } from "../convex/parsers";
import { bcaQrisEmail, bcaQrisTransaction } from "./fixtures/bca";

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
    bodies: await ctx.db.query("emailBodies").collect(),
    transactions: await ctx.db.query("transactions").collect(),
  }));

beforeEach(() => {
  registry.splice(0);
  vi.stubEnv("INBOUND_EMAIL_SECRET", "test-placeholder");
  vi.stubEnv("OWNER_WORKOS_USER_ID", "user_owner");
});
afterEach(() => {
  registry.splice(0, registry.length, bcaParser);
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("Parser outcomes", () => {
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

test("moveBodies removes legacy fields in pages and preserves existing bodies on repeat", async () => {
  const t = convexTest(schema, modules);
  const existingBody = await t.run(async (ctx) => {
    let bodyId;
    for (let index = 0; index < 26; index++) {
      const emailId = await ctx.db.insert("inboundEmails", {
        ...bcaQrisEmail,
        gmailMessageId: `fictional-bca-move-${index}`,
        receivedAt: bcaQrisEmail.receivedAt + index,
        text: email.text,
        parse: { status: "unrecognized" },
      });
      if (index === 25) {
        bodyId = await ctx.db.insert("emailBodies", {
          emailId,
          text: "Body already stored; keep it.",
          html: slimHtml(bcaQrisEmail.html),
        });
      }
    }
    return ctx.db.get(bodyId!);
  });
  vi.useFakeTimers();
  await t.mutation(internal.inboundEmails.moveBodies, {});
  const firstPage = await rows(t);
  expect(firstPage.emails.filter((row) => row.html === undefined)).toHaveLength(25);
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  const moved = await rows(t);
  for (const row of moved.emails) {
    expect(row).not.toHaveProperty("text");
    expect(row).not.toHaveProperty("html");
  }
  expect(moved.bodies).toHaveLength(26);
  expect(moved.bodies.find((body) => body._id === existingBody!._id)).toEqual(existingBody);
  for (const row of moved.emails) {
    const bodies = moved.bodies.filter((body) => body.emailId === row._id);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      html: slimHtml(bcaQrisEmail.html),
      text: row.gmailMessageId.endsWith("-25") ? existingBody!.text : email.text,
    });
  }
  await t.mutation(internal.inboundEmails.moveBodies, {});
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  expect(await rows(t)).toEqual(moved);

  registry.push(bcaParser);
  await t.mutation(internal.inboundEmails.reparse, {});
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  const parsed = await rows(t);
  expect(parsed.transactions).toHaveLength(26);
  expect(parsed.emails.every((row) => row.parse.status === "parsed")).toBe(true);
  expect(
    parsed.transactions.every((row) => row.amountMinor === bcaQrisTransaction.amountMinor),
  ).toBe(true);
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
      const { text: _text, html: _html, ...slimRow } = seeded.email!;
      expect(await client.query(api.inboundEmails.recent)).toEqual(owner ? [slimRow] : []);
      expect(await client.query(api.inboundEmails.latestReceivedAt)).toBe(
        owner ? email.receivedAt : null,
      );
      expect(await client.query(api.owner.get)).toEqual(owner ? { isOwner: true } : null);
    },
  );
});
