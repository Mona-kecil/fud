// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { flushSync } from "svelte";
import SignedOut from "../src/lib/SignedOut.svelte";
import { act, createElement, createRoot } from "./fixtures/svelte-harness.svelte";
import { renderSvelte } from "./fixtures/render-svelte";
import { createResource } from "../src/lib/resource.svelte";
import { createOwner } from "../src/lib/owner.svelte";
import { createDemo } from "../src/lib/demo-controller.svelte";
import { createSaves } from "../src/lib/nota/saves.svelte";
import { defaultPreferences } from "../domain/preferences";
import { monthData, liveData } from "./fixtures/nota";
import type { Bootstrap } from "../src/lib/bootstrap";
import type { RecordData } from "../src/lib/record-types";

const storage = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn(), clear: vi.fn() }));
vi.mock("../app/snapshot", () => ({
  readSnapshot: storage.read,
  saveSnapshot: storage.save,
  clearSnapshots: storage.clear,
}));
beforeEach(() => {
  storage.clear.mockResolvedValue(undefined);
  storage.save.mockResolvedValue(undefined);
  storage.read.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  sessionStorage.clear();
});
const record = (): RecordData => ({
  data: monthData(),
  trends: { today: "2026-10-09", months: [], groups: [] },
  preferences: { ...defaultPreferences, onboarded: true },
  latestEmailAt: null,
  publicKey: null,
});
const bootstrap = (owner: string): Extract<Bootstrap, { kind: "owner" }> => ({
  kind: "owner",
  owner,
  now: Date.parse("2026-10-09T12:00:00+07:00"),
  url: "/?month=2026-10",
  recordPath: "dashboard?month=2026-10&today=2026-10-09",
  record: { kind: "ready", data: record() },
  gmail: { configured: true, connection: null },
  payee: null,
});

test("ready SSR data seeds the same resource and survives mount without a fetch", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const save = vi.fn(async () => {});
  const data = record();
  const resource = createResource(
    "dashboard?month=2026-10",
    { kind: "ready", data },
    { read: vi.fn(), save },
  );
  expect(resource.data).toEqual(data);
  await resource.mount();
  resource.select("dashboard?month=2026-10");
  expect(resource.data).toEqual(data);
  expect(resource.loading).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledExactlyOnceWith("dashboard?month=2026-10", data);
});

test("path caches reuse earlier months and an old request cannot replace the active path", async () => {
  const old = Promise.withResolvers<Response>();
  const fetch = vi.fn((url: string) =>
    url.endsWith("old") ? old.promise : Promise.resolve(Response.json({ value: url })),
  );
  vi.stubGlobal("fetch", fetch);
  const resource = createResource("first", { kind: "ready", data: { value: "first" } });
  resource.select("old");
  resource.select("new");
  await vi.waitFor(() => expect(resource.data).toEqual({ value: "/api/fud/new" }));
  old.resolve(Response.json({ value: "stale" }));
  await old.promise;
  resource.select("first");
  expect(resource.data).toEqual({ value: "first" });
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("authentication failure clears snapshots and never restores or retains private data", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 401 })),
  );
  const read = vi.fn(async () => ({ private: "saved" }));
  const resource = createResource(
    "record",
    { kind: "ready", data: { private: "server" } },
    { read, save: vi.fn() },
  );
  await resource.refresh(true);
  expect(resource.data).toBeNull();
  expect(resource.failed).toBe(true);
  expect(read).not.toHaveBeenCalled();
  expect(storage.clear).toHaveBeenCalledOnce();
});

test("transport failure may retain the active record but a committed write cannot restore pre-write data", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("offline");
    }),
  );
  const snapshot = { read: vi.fn(async () => ({ version: 0 })), save: vi.fn() };
  const resource = createResource("record", { kind: "ready", data: { version: 1 } }, snapshot);
  await resource.refresh(true);
  expect(resource.data).toEqual({ version: 1 });
  await resource.refresh(false);
  expect(resource.data).toEqual({ version: 1 });
  const writeResource = createResource("record", { kind: "ready", data: { version: 1 } }, snapshot);
  await writeResource.refresh(false);
  expect(writeResource.data).toBeNull();
  expect(snapshot.read).not.toHaveBeenCalled();
});

test("a disposed Owner cannot save a late response into another Owner instance", async () => {
  storage.save.mockResolvedValue(undefined);
  storage.read.mockResolvedValue(undefined);
  const response = Promise.withResolvers<Response>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response.promise),
  );
  const first = createOwner(bootstrap("first"), () => new URL("http://localhost/?month=2026-10"));
  const pending = first.live.refresh!();
  first.dispose();
  const second = createOwner(bootstrap("second"), () => new URL("http://localhost/?month=2026-10"));
  expect(second.live.data?.spentMinor).toBe(60_000_000);
  response.resolve(Response.json(record()));
  await pending;
  expect(storage.save).not.toHaveBeenCalled();
  expect(second.live.unseen.size).toBe(0);
  second.dispose();
});

test("fictional demo data is ready before mount and edits persist and reset without API calls", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const url = () => new URL("http://localhost/demo?month=2026-10");
  const demo = createDemo(url);
  expect(demo.live.data?.transactions.length).toBeGreaterThan(0);
  expect(demo.live).not.toHaveProperty("emails");
  demo.mount();
  await demo.live.setPayeeGroup("NASI BLOSSOM", "food");
  flushSync();
  expect(demo.live.usePayee("NASI BLOSSOM", demo.live.today)?.group).toBe("food");
  const reopened = createDemo(url);
  reopened.mount();
  expect(reopened.live.usePayee("NASI BLOSSOM", reopened.live.today)?.group).toBe("food");
  reopened.live.demo!.reset();
  expect(reopened.live.usePayee("NASI BLOSSOM", reopened.live.today)?.group).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test("optimistic Group saves block conflicting corrections and expose failed retries", async () => {
  const saved = Promise.withResolvers<unknown>();
  const live = liveData({ setPayeeGroup: vi.fn(() => saved.promise) });
  const saves = createSaves(() => live);
  const payee = { name: "GRAB", counterparty: "Grab" };
  saves.save(payee, "transport");
  saves.save(payee, "own");
  expect(saves.pendingGroups.get("GRAB")).toBe("transport");
  await Promise.resolve();
  expect(live.setPayeeGroup).toHaveBeenCalledOnce();
  saved.reject(new Error("fixture failure"));
  await vi.waitFor(() => expect(saves.corrections.errors).toHaveLength(1));
  expect(saves.pendingGroups.size).toBe(0);
  saves.dispose();
});

test("the Svelte harness mounts real components and renders the server compile", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(() => root.render(createElement(SignedOut)));
    expect(container.querySelector('a[href="/sign-in"]')?.textContent).toBe("Masuk");
    expect(await renderSvelte("src/lib/SignedOut.svelte")).toContain('href="/sign-in"');
  } finally {
    await root.unmount();
    container.remove();
  }
});

test("an Owner mount keeps ready Gmail and Payee SSR values without duplicate reads", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const input = { ...bootstrap("owner"), payee: { name: "MISSING PAYEE", data: null } };
  const owner = createOwner(input, () => new URL("http://localhost/?month=2026-10"));
  owner.mount();
  owner.sync();
  await Promise.resolve();
  expect(owner.live.gmail?.status).toEqual(input.gmail);
  expect(owner.live.usePayee("MISSING PAYEE", owner.live.today)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  owner.dispose();
});

test("fresh SSR ids become the unseen baseline and later refresh ids clear when read", async () => {
  const initial = bootstrap("owner");
  const next = {
    ...record(),
    data: monthData({
      transactions: [
        ...record().data.transactions,
        { ...record().data.transactions[0], _id: "fresh" },
      ],
    }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => Response.json(path.endsWith("gmail") ? initial.gmail : next)),
  );
  const owner = createOwner(initial, () => new URL("http://localhost/?month=2026-10"));
  vi.spyOn(Date, "now").mockReturnValue(initial.now);
  owner.sync();
  expect(owner.live.unseen.size).toBe(0);
  await owner.live.refresh!();
  expect([...owner.live.unseen]).toEqual(["fresh"]);
  owner.live.markSeen("fresh");
  expect(owner.live.unseen.size).toBe(0);
  owner.dispose();
});

test.each(["food", null] as const)(
  "corrections settle independently and retry the original merchant spelling for %s",
  async (group) => {
    const grab = Promise.withResolvers<void>();
    const cafe = Promise.withResolvers<void>();
    const write = vi
      .fn()
      .mockReturnValueOnce(grab.promise)
      .mockReturnValueOnce(cafe.promise)
      .mockResolvedValue(undefined);
    const live = liveData({ setPayeeGroup: write });
    const saves = createSaves(() => live);
    const first = { name: "GRAB", counterparty: "Grab* FICTIONAL", group };
    const pending = saves.corrections.submit(first);
    const other = saves.corrections.submit({ name: "CAFE", counterparty: "Cafe", group: "food" });
    cafe.resolve();
    await other;
    expect([...saves.pendingGroups]).toEqual([["GRAB", group]]);
    grab.reject(new Error("fixture"));
    await pending;
    expect(saves.corrections.errors).toEqual([{ ...first, request: 1 }]);
    const retry = saves.corrections.submit(saves.corrections.errors[0]);
    expect(saves.corrections.errors).toEqual([]);
    await retry;
    expect(write).toHaveBeenLastCalledWith("Grab* FICTIONAL", group);
    expect(saves.pendingGroups.size).toBe(0);
    saves.dispose();
  },
);

test("late correction errors cannot reach the next Owner", async () => {
  const result = Promise.withResolvers<void>();
  const live = liveData({ setPayeeGroup: vi.fn(() => result.promise) });
  const saves = createSaves(() => live);
  const input = { name: "GRAB", counterparty: "Grab", group: "transport" as const };
  const attempt = saves.corrections.submit(input);
  saves.dispose();
  result.reject(new Error("fixture"));
  await attempt;
  await saves.corrections.submit({ ...input, name: "CAFE" });
  expect(live.setPayeeGroup).toHaveBeenCalledOnce();
  expect(saves.corrections.errors).toEqual([]);
  expect(createSaves(() => liveData()).pendingGroups.size).toBe(0);
});
