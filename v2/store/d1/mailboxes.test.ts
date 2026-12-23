import { gen, property, registerProfile, type Gen } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import type { Effect } from "effect";
import { afterAll, beforeAll, expect } from "vitest";
import {
  dueAfterMs,
  leaseMs,
  type Failure,
  type Lease,
  type MailboxesShape,
} from "../../core/mailboxes.ts";
import type { CurrentOwner } from "../../core/services.ts";
import { connection, mailboxesContract, plan } from "../mailboxes-contract.ts";
import { makeMemory } from "../memory.ts";
import { addSource, client, gmail, run, type MailHarness } from "../testing.ts";
import { openD1 } from "./harness.ts";

let d1: Awaited<ReturnType<typeof openD1>>;
beforeAll(async () => {
  d1 = await openD1();
});
afterAll(() => d1.dispose());

mailboxesContract("d1", async () => {
  await d1.clear();
  return d1.harness;
});

// A case on D1 is slow by nature, and slower beside the other suites.
registerProfile("d1-mailboxes", { totalGenerationTimeoutMs: null, slowCaseMs: null }, "pr");

type Act =
  | { op: "claim" | "reconnect" | "disconnect" | "find" | "due" }
  | { op: "source"; id: string }
  | { op: "dealt"; stale: boolean; ids: ReadonlyArray<string> }
  | { op: "pass" | "forget"; stale: boolean; id: string }
  | { op: "setAside"; stale: boolean; id: string; reason: Failure }
  | { op: "dueRetry"; stale: boolean; wait: number }
  | { op: "reschedule"; stale: boolean; id: string; tries: number; wait: number | null }
  | { op: "retry"; id: string }
  | { op: "wait"; ms: number }
  | { op: "held" | "recorded"; stale: boolean }
  | { op: "begin"; stale: boolean; through: number; senders: number }
  | { op: "renew"; stale: boolean; to: string }
  | { op: "count"; stale: boolean; id: string; tries: number; wait: number }
  | { op: "refuse"; stale: boolean; id: string; domain: string }
  | { op: "turn"; stale: boolean; page: string | null; again: boolean }
  | { op: "finish"; stale: boolean; back: boolean }
  | { op: "fail"; stale: boolean; error: "temporary" | "reconnect" | null; count: boolean };

const hour = 60 * 60_000;
const stale = gen.constantFrom(false, false, false, true);
const id = gen.constantFrom("m1", "m2", "a.b", '"q"', "$[0]");

const act: Gen<Act> = gen.oneOf(
  gen.record({ op: gen.constant("claim" as const) }),
  gen.record({ op: gen.constant("claim" as const) }),
  gen.record({
    op: gen.constant("wait" as const),
    ms: gen.constantFrom(1, leaseMs - 1, leaseMs, dueAfterMs),
  }),
  gen.record({ op: gen.constantFrom("find", "due", "reconnect", "disconnect") }) as Gen<Act>,
  gen.record({
    op: gen.constant("begin" as const),
    stale,
    through: gen.constantFrom(0, 2_000_000, 3_000_000),
    senders: gen.int({ min: 0, max: 2 }),
  }),
  gen.record({ op: gen.constantFrom("held", "recorded"), stale }) as Gen<Act>,
  gen.record({ op: gen.constant("renew" as const), stale, to: gen.constantFrom("a", "b") }),
  gen.record({
    op: gen.constant("count" as const),
    stale,
    id,
    tries: gen.int({ min: 0, max: 7 }),
    wait: gen.constantFrom(0, 60_000),
  }),
  gen.record({
    op: gen.constant("refuse" as const),
    stale,
    id,
    domain: gen.constantFrom("bank.co.id", "shop.test"),
  }),
  gen.record({ op: gen.constant("source" as const), id }),
  gen.record({
    op: gen.constant("dealt" as const),
    stale,
    ids: gen.array(id, { maxLength: 5 }),
  }),
  gen.record({ op: gen.constantFrom("pass", "forget"), stale, id }) as Gen<Act>,
  gen.record({
    op: gen.constant("setAside" as const),
    stale,
    id,
    reason: gen.constantFrom<Failure>("headers", "body", "model", "store", "killed"),
  }),
  gen.record({
    op: gen.constant("dueRetry" as const),
    stale,
    wait: gen.constantFrom(0, hour, 200 * hour),
  }),
  gen.record({
    op: gen.constant("reschedule" as const),
    stale,
    id,
    tries: gen.int({ min: 0, max: 6 }),
    wait: gen.constantFrom(null, 0, hour),
  }),
  gen.record({ op: gen.constant("retry" as const), id }),
  gen.record({
    op: gen.constant("turn" as const),
    stale,
    page: gen.constantFrom(null, "p2"),
    again: gen.bool(),
  }),
  gen.record({ op: gen.constant("finish" as const), stale, back: gen.bool() }),
  gen.record({
    op: gen.constant("fail" as const),
    stale,
    error: gen.constantFrom("temporary", "reconnect", null),
    count: gen.bool(),
  }) as Gen<Act>,
);

const senders = [
  [],
  [{ kind: "domain" as const, domain: "bank.test" }],
  [{ kind: "forwarded" as const, subject: "Fwd: Toko 'x' 50% $.a" }],
];

/** Runs the acts and returns what each one answered and the mailbox after it. */
async function trace(harness: MailHarness, owner: string, acts: ReadonlyArray<Act>) {
  const box: MailboxesShape = harness.mailboxes;
  let now = 100 * dueAfterMs;
  let connections = 0;
  const connect = () => harness.connectMailbox(owner, connection(`${owner}-${connections}`));
  await connect();
  const leases: Lease[] = [];
  const sources = new Set<string>();
  const go = <A, E>(effect: Effect.Effect<A, E, CurrentOwner>) => run(owner, effect, now);
  const seen: unknown[] = [];
  for (const each of acts) {
    const current = leases.at(-1) ?? { connectionId: `${owner}-0`, token: "none" };
    const lease = "stale" in each && each.stale ? (leases.at(-2) ?? current) : current;
    const answer = await (async () => {
      switch (each.op) {
        case "wait":
          return (now += each.ms);
        case "reconnect":
          connections++;
          return connect();
        case "disconnect":
          return harness.disconnectGmail(owner);
        case "claim": {
          const claimed = await go(box.claim(`${owner}-${connections}`));
          if (claimed) leases.push(claimed.lease);
          return claimed?.mailbox ?? null;
        }
        case "find":
          return null;
        case "due":
          return (await go(box.due())).filter((due) => due.ownerId === owner).length;
        case "held":
          return go(box.held(lease));
        case "recorded":
          return go(box.recorded(lease));
        case "begin":
          return go(
            box.begin(lease, plan({ through: each.through, senders: senders[each.senders]! })),
          );
        case "renew":
          return go(box.renewTokens(lease, each.to));
        case "count":
          return go(box.countTry(lease, each.id, each.tries, each.wait && now + each.wait));
        case "refuse":
          return go(box.refuse(lease, each.id, each.domain));
        case "source": {
          if (sources.has(each.id)) return null;
          sources.add(each.id);
          await client(harness.adapter, owner).commit([
            addSource(gmail(`s-${sources.size}`, each.id, "kotak@contoh.test")),
          ]);
          return null;
        }
        case "dealt":
          return [
            ...(await go(box.dealt(lease, "kotak@contoh.test", each.ids))),
          ].sort();
        case "pass":
          return go(box.pass(lease, each.id));
        case "forget":
          return go(box.forget(lease, each.id));
        case "setAside":
          return go(box.setAside(lease, each.id, each.reason));
        case "dueRetry":
          return go(box.dueRetry(lease, now + each.wait));
        case "reschedule":
          return go(
            box.reschedule(
              lease,
              each.id,
              each.tries,
              each.wait === null ? null : now + each.wait,
            ),
          );
        case "retry":
          return go(box.retry(each.id));
        case "turn":
          return go(box.turnPage(lease, each.page, each.again));
        case "finish":
          return go(box.finish(lease, each.back));
        case "fail":
          return go(
            box.fail(lease, each.error, each.count ? { tries: 1, retryAt: now + 5 } : undefined),
          );
      }
    })();
    seen.push([
      each.op,
      answer,
      await go(box.find()),
      await go(box.setAsides()),
      await go(box.refusals()),
    ]);
  }
  // Connection ids carry the Owner, so take it out before comparing.
  return JSON.parse(JSON.stringify(seen).replaceAll(owner, "o")) as unknown[];
}

let cases = 0;

propTest(
  "mailboxes: D1 and memory answer alike",
  { profile: "d1-mailboxes", maxRuns: 60, timeout: 300_000 },
  property(gen.array(act, { maxLength: 30 }), async (acts) => {
    await d1.clear();
    const owner = `owner-${++cases}`;
    expect(await trace(d1.harness, owner, acts)).toEqual(await trace(makeMemory(), owner, acts));
  }),
);
