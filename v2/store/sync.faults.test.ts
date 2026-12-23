// The ways a mailbox run once lost, stalled or looped, one case each.
import { describe, expect, test } from "vitest";
import { passed } from "../ingest/fake-google.ts";
import { fromBank, minute, start, syncWorld, type Call } from "./sync-world.ts";

const failingFirst = (times: number, kind: Call["kind"], outcome: "fail" | "kill" = "fail") => {
  let seen = 0;
  return (call: Call) => (call.kind === kind && seen++ < times ? outcome : undefined);
};

/** Jobs far enough apart that every wait and lease ends. */
const jobs = async (world: Awaited<ReturnType<typeof syncWorld>>, count: number) => {
  for (let each = 0; each < count; each++) {
    world.now += 40 * minute;
    await world.job();
  }
};

describe("a healthy email is never marked unread because calls failed or jobs died", () => {
  test("D1 fails the commit six times", async () => {
    const world = await syncWorld([fromBank("m1")]);
    world.fault = failingFirst(6, "commit");
    await jobs(world, 8);
    expect(await world.sources()).not.toEqual({ m1: "unread" });
    await world.days(20);
    expect(await world.sources()).toEqual({ m1: "read" });
  });

  test("a job is killed at Gemini on every try", async () => {
    const world = await syncWorld([fromBank("m1")]);
    world.fault = (call) => (call.kind === "gemini" && call.id === "m1" ? "kill" : undefined);
    await jobs(world, 9);
    expect(await world.sources()).not.toEqual({ m1: "unread" });
    world.fault = () => {};
    await world.days(20);
    expect(await world.sources()).toEqual({ m1: "read" });
  });

  test("one Gmail blip follows five Gemini failures", async () => {
    const world = await syncWorld([fromBank("m1")]);
    world.fault = failingFirst(5, "gemini");
    await jobs(world, 5);
    world.fault = failingFirst(1, "body");
    await jobs(world, 1);
    world.fault = () => {};
    expect(await world.sources()).not.toEqual({ m1: "unread" });
    await world.days(20);
    expect(await world.sources()).toEqual({ m1: "read" });
  });

  test("nothing goes to Gemini once a commit was refused for a disconnect", async () => {
    const world = await syncWorld([fromBank("m1")]);
    world.fault = failingFirst(5, "gemini");
    await jobs(world, 5);
    let after: number | null = null;
    world.fault = (call) => {
      if (call.kind !== "commit") return;
      world.disconnect();
      after ??= world.calls.length;
    };
    await jobs(world, 1);
    expect(after).not.toBeNull();
    expect(world.calls.slice(after!).filter((call) => call.kind === "gemini")).toEqual([]);
  });

  test("an email the model cannot read is unread at once", async () => {
    const world = await syncWorld([fromBank("m1", { text: "BURAM" })]);
    await world.days(1);
    expect(await world.sources()).toEqual({ m1: "unread" });
  });
});

describe("no email stalls the rest, and no job loops", () => {
  test("Gmail always fails one message's headers", async () => {
    const world = await syncWorld([
      fromBank("m1"),
      fromBank("m2", { receivedAt: start - 2 * minute }),
    ]);
    world.fault = (call) => (call.kind === "headers" && call.id === "m1" ? "fail" : undefined);
    await world.days(20);
    expect(await world.sources()).toEqual({ m2: "read" });
    expect((await world.find())!.run).toBeNull();
  });

  test("a page token that always expires leaves the run to cron", async () => {
    const world = await syncWorld(
      [fromBank("m1"), fromBank("m2", { receivedAt: start - 2 * minute })],
      1,
    );
    world.fault = (call) => {
      if (call.kind === "list") world.google.state.tokenEpoch++;
    };
    // The first job reads m1, the second turns the page, the third finds the token gone.
    await world.job();
    await world.job();
    const step = await world.job();
    expect(step).toMatchObject({ again: false, failed: "GmailPageExpired" });
  });

  test("more refused mail than a run used to remember is each read once", async () => {
    const forged = Array.from({ length: 505 }, (_, at) =>
      fromBank(`f${at}`, { receivedAt: start - (at + 1) * 1000, authentication: [] }),
    );
    const world = await syncWorld(forged);
    await world.days(1);
    expect((await world.find())!.run).toBeNull();
    const asked = world.calls.filter((call) => call.kind === "headers").length;
    expect(asked).toBe(505);
  });
});

describe("a set-aside email", () => {
  test("is tried six times, then once after each longer wait, then waits for the Owner", async () => {
    const world = await syncWorld([fromBank("m1")]);
    world.fault = (call) => (call.kind === "gemini" ? "fail" : undefined);
    await world.days(30);
    expect(world.calls.filter((call) => call.kind === "gemini")).toHaveLength(6 + 5);
    const mailboxes = world.harness.mailboxes;
    expect(await world.go(mailboxes.setAsides())).toMatchObject([
      { messageId: "m1", reason: "model", tries: 5, nextTryAt: null },
    ]);
    expect((await world.find())!.run).toBeNull();

    world.fault = () => {};
    await world.days(1);
    expect(await world.sources()).toEqual({});
    await world.go(mailboxes.retry("m1"));
    await world.days(1);
    expect(await world.sources()).toEqual({ m1: "read" });
    expect(await world.go(mailboxes.setAsides())).toEqual([]);
  });

  test("a short outage costs one of the emails that are due its turn, not all", async () => {
    const ids = ["m1", "m2", "m3", "m4"];
    const world = await syncWorld(ids.map((id) => fromBank(id)));
    world.fault = (call) => (call.kind === "gemini" ? "fail" : undefined);
    await jobs(world, 28);
    expect(await world.go(world.harness.mailboxes.setAsides())).toHaveLength(4);
    const asked = () => world.calls.filter((call) => call.kind === "gemini").length;
    const before = asked();
    // A day on, all four are due. The first tick may only close the run left open.
    world.now += 24 * 60 * minute;
    for (let tick = 0; tick < 2; tick++) {
      for (let each = 0; each < 20; each++) {
        const step = await world.job();
        if (step === "killed" || !step.again) break;
      }
      world.now += 20 * minute;
    }
    expect(asked() - before).toBeLessThanOrEqual(2);
    expect(asked()).toBeGreaterThan(before);
    world.fault = () => {};
    await world.days(2);
    expect(await world.sources()).toEqual(Object.fromEntries(ids.map((id) => [id, "read"])));
  });

  test("D1 refuses one email's commit every time, and the rest is read", async () => {
    const world = await syncWorld([
      fromBank("m1"),
      fromBank("m2", { receivedAt: start - 2 * minute }),
    ]);
    let reading = "";
    world.fault = (call) => {
      if (call.kind === "gemini") reading = call.id;
      return call.kind === "commit" && reading === "m1" ? "fail" : undefined;
    };
    await world.days(20);
    expect(await world.sources()).toEqual({ m2: "read" });
    expect(await world.go(world.harness.mailboxes.setAsides())).toMatchObject([
      { messageId: "m1", reason: "store" },
    ]);
    expect((await world.find())!.run).toBeNull();
  });
});

describe("a sign-in is asked only when Google refuses it", () => {
  test("an access token Google dropped early is renewed", async () => {
    const world = await syncWorld([fromBank("m1")]);
    // One job reads, the next closes the window.
    await world.job();
    await world.job();
    world.google.state.accessTokens.clear();
    world.google.mails.set("m2", fromBank("m2", { receivedAt: world.now }));
    // Within the hour the cached token claims to live.
    world.now += 20 * minute;
    await world.job();
    expect((await world.find())!.lastError).toBeNull();
    expect(await world.sources()).toEqual({ m1: "read", m2: "read" });
  });

  test("an empty 200 is an empty search", async () => {
    const world = await syncWorld([]);
    const answer = world.google.answer;
    world.google.answer = (url, init) =>
      world.google.what(url).kind === "list" ? new Response("") : answer(url, init);
    expect(await world.job()).toMatchObject({ failed: null });
    expect((await world.find())!.lastImportedAt).not.toBeNull();
  });
});

describe("refusals", () => {
  test("a look back does not count a refused mail again", async () => {
    const world = await syncWorld([fromBank("m1", { authentication: [passed("other.test")] })]);
    await world.days(5);
    expect(await world.go(world.harness.mailboxes.refusals())).toEqual({ "bank.test": 1 });
  });
});
