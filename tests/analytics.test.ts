// @vitest-environment node
import { Miniflare } from "miniflare";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { analyticsId } from "../domain/analytics";
import { applyMigrations } from "../scripts/local-schema.mjs";
import { Analytics, readAnalytics, setAnalytics } from "../worker/analytics";

let runtime: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
const sends = vi.fn<(url: string, body: string) => void>();

const keyed = () => ({ DB: db, POSTHOG_KEY: "phc_fixture", ANALYTICS_ID_SECRET: "fixture-secret" });

beforeAll(async () => {
  runtime = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok'); } }",
    compatibilityDate: "2026-07-30",
    d1Databases: ["DB"],
  });
  db = await runtime.getD1Database("DB");
  await applyMigrations(db);
}, 30_000);

afterAll(async () => runtime?.dispose());

beforeEach(async () => {
  await db.prepare("DELETE FROM ownerAnalytics").run();
  sends.mockClear();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sends(url, String(init.body));
    return new Response("{}");
  });
});

afterEach(() => vi.unstubAllGlobals());

test("an event leaves with a keyed hash of the user id and no personal fields", async () => {
  const analytics = new Analytics(keyed());
  analytics.for("user_01ABC")({ name: "payment_deleted", by: "owner" });
  await analytics.flush();
  expect(sends).toHaveBeenCalledTimes(1);
  const [url, body] = sends.mock.calls[0];
  expect(url).toBe("https://eu.i.posthog.com/batch/");
  expect(body).not.toContain("user_01ABC");
  const sent = JSON.parse(body);
  expect(sent.batch).toEqual([
    {
      event: "payment_deleted",
      distinct_id: await analyticsId("fixture-secret", "user_01ABC"),
      timestamp: expect.any(String),
      properties: { by: "owner", $ip: null, $geoip_disable: true },
    },
  ]);
  expect(sent.batch[0].distinct_id).toMatch(/^[0-9a-f]{64}$/);
});

test("the ids of two people differ and one person keeps one id", async () => {
  expect(await analyticsId("fixture-secret", "user_a")).not.toBe(
    await analyticsId("fixture-secret", "user_b"),
  );
  expect(await analyticsId("fixture-secret", "user_a")).toBe(
    await analyticsId("fixture-secret", "user_a"),
  );
  expect(await analyticsId("another-secret", "user_a")).not.toBe(
    await analyticsId("fixture-secret", "user_a"),
  );
});

test("an Owner who turned analytics off sends nothing and others still send", async () => {
  await setAnalytics(db, "quiet", false);
  const analytics = new Analytics(keyed());
  analytics.for("quiet")({ name: "gmail_connected" });
  analytics.for("loud")({ name: "gmail_disconnected" });
  await analytics.flush();
  expect(sends).toHaveBeenCalledTimes(1);
  const names = JSON.parse(sends.mock.calls[0][1]).batch.map(
    (item: { event: string }) => item.event,
  );
  expect(names).toEqual(["gmail_disconnected"]);

  sends.mockClear();
  const onlyQuiet = new Analytics(keyed());
  onlyQuiet.for("quiet")({ name: "gmail_connected" });
  await onlyQuiet.flush();
  expect(sends).not.toHaveBeenCalled();
});

test("turning analytics back on resumes sending", async () => {
  await setAnalytics(db, "person", false);
  expect(await readAnalytics(db, "person")).toBe(false);
  await setAnalytics(db, "person", true);
  expect(await readAnalytics(db, "person")).toBe(true);
  const analytics = new Analytics(keyed());
  analytics.for("person")({ name: "alerts_turned_on" });
  await analytics.flush();
  expect(sends).toHaveBeenCalledTimes(1);
});

test("an Owner with no row has analytics on", async () => {
  expect(await readAnalytics(db, "new-person")).toBe(true);
});

test("a missing key or secret makes every call a silent no-op", async () => {
  for (const env of [
    { DB: db },
    { DB: db, POSTHOG_KEY: "phc_fixture" },
    { DB: db, ANALYTICS_ID_SECRET: "fixture-secret" },
  ]) {
    const analytics = new Analytics(env);
    analytics.for("user")({ name: "alerts_turned_on" });
    await analytics.flush();
  }
  expect(sends).not.toHaveBeenCalled();
});

test("PostHog failing never throws into the caller", async () => {
  vi.stubGlobal("fetch", async () => {
    throw new Error("down");
  });
  const analytics = new Analytics(keyed());
  analytics.for("user")({ name: "alerts_turned_on" });
  await expect(analytics.flush()).resolves.toBeUndefined();
});

test("a custom host receives the batch", async () => {
  const analytics = new Analytics({ ...keyed(), POSTHOG_HOST: "https://us.i.posthog.com/" });
  analytics.for("user")({ name: "alerts_turned_off" });
  await analytics.flush();
  expect(sends.mock.calls[0][0]).toBe("https://us.i.posthog.com/batch/");
});
