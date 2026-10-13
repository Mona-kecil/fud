import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import { registry } from "../convex/parsers";

const webpush = vi.hoisted(() => ({ setVapidDetails: vi.fn(), sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ default: webpush }));
const modules = import.meta.glob("../convex/**/*.{ts,js}");
const originalRegistry = [...registry];
const now = Date.parse("2026-10-13T12:00:00+07:00");
const email = (id: string, amountMinor = 65_000_000) => ({
  gmailMessageId: id,
  from: "notification@example.com",
  subject: id,
  receivedAt: now,
  text: String(amountMinor),
});
const transaction = (amountMinor: number, date = "2026-10-13") => ({
  amountMinor,
  currency: "IDR",
  direction: "debit" as const,
  counterparty: "Fictional shop",
  occurredAt: Date.parse(`${date}T12:00:00+07:00`),
});
const parser = {
  id: "alert-fixture",
  matchesSender: () => true,
  parse: (input: { text?: string; subject: string }) => ({
    ...transaction(Number(input.text)),
    reference: input.subject,
  }),
};
const subscriptions = (t: TestConvex<typeof schema>) =>
  t.run((ctx) => ctx.db.query("pushSubscriptions").collect());
const alertRows = (t: TestConvex<typeof schema>) =>
  t.run((ctx) => ctx.db.query("monthAlerts").collect());
const schedules = (t: TestConvex<typeof schema>) =>
  t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());

const subscription = {
  endpoint: "https://push.example.com/fictional",
  p256dh: "fictional-key",
  auth: "fictional-auth",
};

async function seed(
  t: TestConvex<typeof schema>,
  months = ["2026-07", "2026-08", "2026-09"],
  amount = 40_000_000,
  subscribed = true,
) {
  return t.run(async (ctx) => {
    if (subscribed) await ctx.db.insert("pushSubscriptions", subscription);
    const { text: _text, ...row } = email("history");
    const emailId = await ctx.db.insert("inboundEmails", {
      ...row,
      parse: { status: "unrecognized" },
    });
    for (const month of months) {
      await ctx.db.insert("transactions", {
        ...transaction(amount, `${month}-01`),
        emailId,
        parserId: "fixture",
      });
    }
    return emailId;
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubEnv("OWNER_WORKOS_USER_ID", "user_owner");
  vi.stubEnv("VAPID_PUBLIC_KEY", "fictional-public-key");
  vi.stubEnv("VAPID_PRIVATE_KEY", "fictional-private-key");
  vi.stubEnv("VAPID_SUBJECT", "mailto:owner@example.com");
  registry.splice(0, registry.length, parser);
  webpush.setVapidDetails.mockReset();
  webpush.sendNotification.mockReset().mockResolvedValue({});
});
afterEach(() => {
  registry.splice(0, registry.length, ...originalRegistry);
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

test("a new Transaction crossing Far above schedules one send; another qualifying email sends no second Alert", async () => {
  const t = convexTest(schema, modules);
  await seed(t);
  await t.mutation(internal.inboundEmails.receive, { email: email("first") });
  expect(await alertRows(t)).toMatchObject([{ month: "2026-10", sentAt: now }]);
  const scheduled = await schedules(t);
  expect(scheduled).toHaveLength(1);
  expect(scheduled[0]).toMatchObject({
    name: "push:send",
    args: [{ alert: { today: "2026-10-13", everydayMinor: 65_000_000, usualMinor: 40_000_000 } }],
  });
  await t.mutation(internal.inboundEmails.receive, { email: email("second", 5_000_000) });
  expect(await alertRows(t)).toHaveLength(1);
  expect(await schedules(t)).toEqual(scheduled);
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
});

test.each([45_000_000, 40_000_000, 30_000_000])(
  "Everyday %i does not reach the red Sign",
  async (amount) => {
    const t = convexTest(schema, modules);
    await seed(t);
    await t.mutation(internal.inboundEmails.receive, { email: email("not-far", amount) });
    expect(await alertRows(t)).toEqual([]);
    expect(await schedules(t)).toEqual([]);
  },
);

test.each(["reference", "gmail"])(
  "a %s duplicate does not evaluate an already far month",
  async (duplicate) => {
    const t = convexTest(schema, modules);
    const emailId = await seed(t);
    const transactionId = await t.run((ctx) =>
      ctx.db.insert("transactions", {
        ...transaction(70_000_000),
        emailId,
        parserId: "fixture",
        reference: "copy",
      }),
    );
    if (duplicate === "gmail") {
      await t.run((ctx) =>
        ctx.db.insert("inboundEmails", {
          gmailMessageId: "copy",
          from: email("copy").from,
          subject: "copy",
          receivedAt: now,
          parse: { status: "parsed", transactionId },
        }),
      );
    }
    await t.mutation(internal.inboundEmails.receive, { email: email("copy") });
    expect(await alertRows(t)).toEqual([]);
    expect(await schedules(t)).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("transactions").collect())).toHaveLength(4);
  },
);

test("reparse can insert a new far Transaction without an Alert", async () => {
  const t = convexTest(schema, modules);
  await seed(t);
  registry.splice(0);
  await t.mutation(internal.inboundEmails.receive, { email: email("reparse") });
  registry.push(parser);
  await t.mutation(internal.inboundEmails.reparse, {});
  expect(await alertRows(t)).toEqual([]);
  expect(await schedules(t)).toEqual([]);
  expect(await t.run((ctx) => ctx.db.query("transactions").collect())).toHaveLength(4);
});

test.each([{ months: [] }, { months: ["2026-08", "2026-09"] }])(
  "without three prior months $months there is no Alert",
  async ({ months }) => {
    const t = convexTest(schema, modules);
    await seed(t, months);
    await t.mutation(internal.inboundEmails.receive, { email: email("no-usual") });
    expect(await alertRows(t)).toEqual([]);
    expect(await schedules(t)).toEqual([]);
  },
);

test("a far month waits for a subscribed device and VAPID settings before it records an Alert", async () => {
  const t = convexTest(schema, modules);
  await seed(t, undefined, undefined, false);
  await t.mutation(internal.inboundEmails.receive, { email: email("unsubscribed") });
  expect(await alertRows(t)).toEqual([]);
  expect(await schedules(t)).toEqual([]);

  await t.run((ctx) => ctx.db.insert("pushSubscriptions", subscription));
  vi.stubEnv("VAPID_PRIVATE_KEY", "");
  await t.mutation(internal.inboundEmails.receive, { email: email("no-keys", 1_000_000) });
  expect(await alertRows(t)).toEqual([]);
  expect(await schedules(t)).toEqual([]);

  vi.stubEnv("VAPID_PRIVATE_KEY", "fictional-private-key");
  await t.mutation(internal.inboundEmails.receive, { email: email("subscribed", 1_000_000) });
  expect(await alertRows(t)).toMatchObject([{ month: "2026-10" }]);
  expect(await schedules(t)).toHaveLength(1);
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
});

test("a zero usual creates no Alert", async () => {
  const t = convexTest(schema, modules);
  await seed(t, undefined, 0);
  await t.mutation(internal.inboundEmails.receive, { email: email("zero-usual") });
  expect(await alertRows(t)).toEqual([]);
  expect(await schedules(t)).toEqual([]);
});

test("the next Jakarta month gets its own Alert and old months never get rows", async () => {
  const t = convexTest(schema, modules);
  await seed(t);
  await t.mutation(internal.inboundEmails.receive, { email: email("october") });
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  vi.setSystemTime(Date.parse("2026-10-31T17:00:00Z"));
  registry.splice(0, registry.length, {
    ...parser,
    parse: (input) => ({
      ...transaction(Number(input.text), "2026-11-01"),
      reference: input.subject,
    }),
  });
  await seed(t, ["2026-10"], 40_000_000);
  await t.mutation(internal.inboundEmails.receive, { email: email("november", 75_000_000) });
  expect((await alertRows(t)).map(({ month }) => month)).toEqual(["2026-10", "2026-11"]);
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
});

test.each(["none", "intruder", "owner", "unset-owner"])(
  "subscription writes and public key are Owner gated: %s",
  async (caller) => {
    const t = convexTest(schema, modules);
    const client =
      caller === "none"
        ? t
        : t.withIdentity({ subject: caller === "intruder" ? "user_intruder" : "user_owner" });
    if (caller === "unset-owner") vi.stubEnv("OWNER_WORKOS_USER_ID", "");
    const owner = caller === "owner";
    expect(await client.query(api.pushSubscriptions.publicKey, {})).toBe(
      owner ? "fictional-public-key" : null,
    );
    if (owner) {
      await client.mutation(api.pushSubscriptions.subscribe, subscription);
      await client.mutation(api.pushSubscriptions.subscribe, {
        ...subscription,
        p256dh: "replacement-key",
      });
      expect(await subscriptions(t)).toMatchObject([
        { ...subscription, p256dh: "replacement-key" },
      ]);
      expect(await subscriptions(t)).toHaveLength(1);
      await client.mutation(api.pushSubscriptions.unsubscribe, { endpoint: subscription.endpoint });
      await client.mutation(api.pushSubscriptions.unsubscribe, { endpoint: subscription.endpoint });
    } else {
      await expect(client.mutation(api.pushSubscriptions.subscribe, subscription)).rejects.toThrow(
        "Only the Owner",
      );
      await t.run((ctx) => ctx.db.insert("pushSubscriptions", subscription));
      await expect(
        client.mutation(api.pushSubscriptions.unsubscribe, { endpoint: subscription.endpoint }),
      ).rejects.toThrow("Only the Owner");
      expect(await subscriptions(t)).toMatchObject([subscription]);
      return;
    }
    expect(await subscriptions(t)).toEqual([]);
  },
);

test("the send action prunes 404/410, keeps transient failures, and sends the payload to every device", async () => {
  const t = convexTest(schema, modules);
  for (const status of [404, 410, 500, 201]) {
    await t.run((ctx) =>
      ctx.db.insert("pushSubscriptions", {
        ...subscription,
        endpoint: `https://push.example.com/${status}`,
      }),
    );
  }
  webpush.sendNotification.mockImplementation(async ({ endpoint }: { endpoint: string }) => {
    const statusCode = Number(endpoint.split("/").at(-1));
    if (statusCode !== 201) throw { statusCode };
    return {};
  });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await t.action(internal.push.send, {
      alert: { today: "2026-10-13", everydayMinor: 65_000_000, usualMinor: 40_000_000 },
    });
    expect(webpush.setVapidDetails).toHaveBeenCalledWith(
      "mailto:owner@example.com",
      "fictional-public-key",
      "fictional-private-key",
    );
    expect(webpush.sendNotification).toHaveBeenCalledTimes(4);
    expect(webpush.sendNotification).toHaveBeenCalledWith(
      {
        endpoint: "https://push.example.com/201",
        keys: { p256dh: subscription.p256dh, auth: subscription.auth },
      },
      JSON.stringify({
        title: "Far above usual",
        body: "Everyday Rp 650 rb by 13 Oct — Rp 250 rb above usual.",
        url: "/",
      }),
    );
    expect((await subscriptions(t)).map(({ endpoint }) => endpoint)).toEqual([
      "https://push.example.com/500",
      "https://push.example.com/201",
    ]);
  } finally {
    log.mockRestore();
  }
});

test.each(["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"])(
  "missing %s logs and returns without sending",
  async (key) => {
    vi.stubEnv(key, "");
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const t = convexTest(schema, modules);
      await t.action(internal.push.send, {
        alert: { today: "2026-10-13", everydayMinor: 65_000_000, usualMinor: 40_000_000 },
      });
      expect(log).toHaveBeenCalled();
      expect(webpush.sendNotification).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  },
);
