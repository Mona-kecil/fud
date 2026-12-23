// Two rules of a mailbox run, each over every place a fault can start. No outage, wherever it
// starts in a job, leaves a healthy mail unread or unread forever. The window closes over no
// mail that stayed, though offset page tokens shift when one leaves.
import { gen, property, registerProfile, type Gen } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect } from "vitest";
import { makeStore } from "../core/commit.ts";
import { dueAfterMs } from "../core/mailboxes.ts";
import type { Sender } from "../core/model.ts";
import { passed } from "../ingest/fake-google.ts";
import { bank, day, fromBank, minute, start, syncWorld, type Call, type Outcome } from "./sync-world.ts";

const shop: Sender = { kind: "domain", domain: "shop.test" };

type World = Awaited<ReturnType<typeof syncWorld>>;

// A case is many jobs, and slower beside the other suites.
registerProfile("sync", { totalGenerationTimeoutMs: null, slowCaseMs: null }, "pr");

/** What goes wrong for one job. */
type Down = "none" | "gemini" | "gmail" | "gmail from the body on" | "d1" | "kill" | "one call";

function faultOf(down: Down, at: number): (call: Call) => Outcome {
  let seen = 0;
  let gone = false;
  return (call) => {
    const google = call.kind !== "gemini" && call.kind !== "commit";
    switch (down) {
      case "none":
        return;
      case "gemini":
        return call.kind === "gemini" ? "fail" : undefined;
      case "gmail":
        return google ? "fail" : undefined;
      case "gmail from the body on":
        gone ||= call.kind === "body";
        return gone && google ? "fail" : undefined;
      case "d1":
        return call.kind === "commit" ? "fail" : undefined;
      case "kill":
        return call.kind === "gemini" ? "kill" : undefined;
      case "one call":
        return seen++ === at ? "fail" : undefined;
    }
  };
}

/** The window of the run in hand, or of a new one, job by job. */
async function finishRun(world: World, between: (job: number) => void = () => {}) {
  world.now += dueAfterMs;
  for (let job = 0; job < 200; job++) {
    // Past whatever wait the last try left.
    world.now = Math.max(world.now, (await world.find())!.retryAt);
    await world.job();
    if ((await world.find())!.run === null) return;
    between(job);
  }
  throw new Error("the run never finished");
}

propTest(
  "sync: no outage, wherever it starts in a job, leaves a healthy mail unread",
  { profile: "sync", maxRuns: 500, timeout: 300_000 },
  property(
    gen.array(
      gen.record({
        down: gen.constantFrom(
          "gemini",
          "gemini",
          "gemini",
          "gemini",
          "gmail",
          "gmail from the body on",
          "d1",
          "kill",
          "one call",
          "none",
        ) as Gen<Down>,
        at: gen.int({ min: 0, max: 5 }),
      }),
      { maxLength: 24 },
    ),
    async (jobs, cx) => {
      const world = await syncWorld([fromBank("m1")]);
      for (const { down, at } of jobs) {
        world.now += 40 * minute;
        world.fault = faultOf(down, at);
        await world.job();
        expect(Object.values(await world.sources())).not.toContain("unread");
      }
      const rows = await world.go(world.harness.mailboxes.setAsides());
      cx.collect(rows.length ? "set aside" : "never set aside");

      world.fault = () => {};
      // The first run can still set the mail aside. The next one is past the longest wait, so
      // whatever still has a turn gets it.
      await finishRun(world);
      world.now += 8 * day;
      await finishRun(world);
      // What used up its turns waits for the Owner.
      for (const row of await world.go(world.harness.mailboxes.setAsides())) {
        expect(row.nextTryAt).toBeNull();
        await world.go(world.harness.mailboxes.retry(row.messageId));
      }
      await finishRun(world);
      expect(await world.sources()).toEqual({ m1: "read" });
      expect(await world.go(world.harness.mailboxes.setAsides())).toEqual([]);
    },
  ).cover("set aside", 10),
);

propTest(
  "sync: a run closes over no mail that stayed, whichever one mail left the search",
  { profile: "sync", maxRuns: 400, timeout: 300_000 },
  property(
    gen.record({
      // One sender is read first. The other joins, so its mail waits among mail already read.
      domains: gen.array(gen.constantFrom("bank.test" as const, "bank.test", "shop.test"), {
        minLength: 2,
        maxLength: 7,
      }),
      pageSize: gen.int({ min: 1, max: 3 }),
      after: gen.int({ min: 0, max: 8 }),
      victim: gen.int({ min: 0, max: 6 }),
    }),
    async ({ domains, pageSize, after, victim }, cx) => {
      const mails = domains.map((domain, at) =>
        fromBank(`m${at}`, {
          from: `alerts@${domain}`,
          authentication: [passed(domain)],
          // The first is the newest, so the order here is the order a search lists.
          receivedAt: start - (at + 1) * minute,
        }),
      );
      const world = await syncWorld(mails, pageSize);
      const listen = (senders: ReadonlyArray<Sender>) =>
        world.go(
          makeStore(world.harness.adapter).commit({ kind: "owner" }, [
            { op: "set", entity: "settings", set: { senders } },
          ]),
        );
      await finishRun(world);
      await listen([bank, shop]);
      const gone = `m${victim % domains.length}`;
      let left = false;
      await finishRun(world, (job) => {
        if (job === after) left = world.google.mails.delete(gone);
      });
      cx.collect(left ? "left during the run" : "stayed");
      cx.collect(domains.length > pageSize ? "pages" : "one page");
      const sources = await world.sources();
      for (const id of world.google.mails.keys()) expect([id, sources[id]]).toEqual([id, "read"]);
    },
  )
    .cover("left during the run", 25)
    .cover("pages", 50),
);
