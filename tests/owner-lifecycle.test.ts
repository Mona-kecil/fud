// @vitest-environment happy-dom
import { SvelteURL } from "svelte/reactivity";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { GmailStatus } from "../domain/gmail";
import { defaultPreferences } from "../domain/preferences";
import {
  generationKey,
  clearSnapshots,
  dropSnapshots,
  readSnapshot,
  saveSnapshot,
} from "../app/snapshot";
import type { Bootstrap, Loaded } from "../src/lib/bootstrap";
import type { RecordData } from "../src/lib/record-types";
import { createOwner } from "../src/lib/owner.svelte";
import { mountOwner } from "../src/lib/owner-lifecycle";
import { payeeData } from "./fixtures/payee";
import { monthData } from "./fixtures/nota";

vi.mock("../app/snapshot", () => ({
  generationKey: "fud.snapshot-generation",
  readSnapshot: vi.fn(async () => undefined),
  saveSnapshot: vi.fn(async () => {}),
  clearSnapshots: vi.fn(async () => {}),
  dropSnapshots: vi.fn(async () => {}),
}));

const gmail = { configured: true, connection: null };
const day = "2026-10-31";
const record = (today = day, spentMinor = 100): RecordData => ({
  data: monthData({ spentMinor }),
  trends: { today, months: [], groups: [] },
  preferences: { ...defaultPreferences, onboarded: true },
  latestEmailAt: null,
  publicKey: null,
});
const fetch = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();
let visibility: DocumentVisibilityState;
let dispose: () => void;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse(`${day}T12:00:00+07:00`) });
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  vi.stubGlobal("fetch", fetch);
});

afterEach(() => {
  dispose();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

function show(state: DocumentVisibilityState) {
  visibility = state;
  document.dispatchEvent(new Event("visibilitychange"));
}

function start(
  month?: string,
  initial: Loaded<RecordData> = { kind: "ready", data: record() },
  initialGmail: GmailStatus = gmail,
  address = "https://example.com/?section=reports",
) {
  const url = new URL(address);
  if (month) url.searchParams.set("month", month);
  const bootstrap: Extract<Bootstrap, { kind: "owner" }> = {
    kind: "owner",
    owner: "first",
    now: Date.now(),
    url: url.href,
    recordPath: `dashboard?month=${month ?? "2026-10"}&today=${day}`,
    record: initial,
    gmail: initialGmail,
    payee: null,
  };
  const owner = createOwner(bootstrap, () => url);
  owner.sync();
  dispose = mountOwner(owner);
  return owner;
}

test("a short switch skips refresh and a longer absence refreshes once without hiding today's totals", async () => {
  const next = Promise.withResolvers<Response>();
  fetch.mockImplementation(async (path) =>
    path.endsWith("gmail") ? Response.json(gmail) : next.promise,
  );
  const { live } = start();
  await vi.advanceTimersByTimeAsync(60_000);
  show("hidden");
  await vi.advanceTimersByTimeAsync(20_000);
  show("visible");
  expect(fetch).not.toHaveBeenCalled();

  show("hidden");
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  show("visible");
  window.dispatchEvent(new Event("pageshow"));
  window.dispatchEvent(new Event("focus"));
  expect(live.data?.spentMinor).toBe(100);
  expect(live.refreshing).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
  show("hidden");
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  show("visible");
  expect(fetch).toHaveBeenCalledTimes(2);
  next.resolve(Response.json(record(day, 200)));
  await vi.advanceTimersByTimeAsync(0);
  expect(live.data?.spentMinor).toBe(200);
  expect(live.refreshing).toBe(false);
});

test("an offline resume keeps same-day data and reports the failed refresh", async () => {
  fetch.mockRejectedValue(new TypeError("offline"));
  const { live } = start();
  show("hidden");
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  show("visible");
  await vi.advanceTimersByTimeAsync(0);
  expect(live.refreshError).toBe(true);
  expect(live.data?.spentMinor).toBe(100);
  expect(readSnapshot).not.toHaveBeenCalled();
});

test("open at Jakarta midnight advances the month, discards a late refresh and schedules tomorrow", async () => {
  vi.setSystemTime(Date.parse("2026-10-31T16:59:59Z"));
  const previous = Promise.withResolvers<Response>();
  const next = Promise.withResolvers<Response>();
  fetch.mockImplementation(async (path) => {
    if (path.endsWith("gmail")) return Response.json(gmail);
    return path.includes(day) ? previous.promise : next.promise;
  });
  const owner = start();
  const pending = owner.live.refresh!();
  await vi.advanceTimersByTimeAsync(1000);
  owner.sync();
  expect(owner.live.month).toBe("2026-11");
  expect(owner.live.today).toBe("2026-11-01");
  expect(owner.live.data).toBeUndefined();
  expect(fetch).toHaveBeenCalledWith(
    "/api/fud/dashboard?month=2026-11&today=2026-11-01",
    expect.anything(),
  );
  next.resolve(Response.json(record("2026-11-01", 300)));
  await vi.advanceTimersByTimeAsync(0);
  previous.resolve(Response.json(record(day, 200)));
  await pending;
  expect(owner.live.data?.spentMinor).toBe(300);
  expect(saveSnapshot).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(1);
  dispose();
  window.dispatchEvent(new Event("pageshow"));
  show("visible");
  expect(vi.getTimerCount()).toBe(0);
});

test("a brief trip into the background over midnight respects an explicit past month", async () => {
  vi.setSystemTime(Date.parse("2026-10-31T16:59:59Z"));
  fetch.mockImplementation(async () => new Response(null, { status: 503 }));
  const { live } = start("2026-08");
  show("hidden");
  await vi.advanceTimersByTimeAsync(2000);
  expect(fetch).not.toHaveBeenCalled();
  show("visible");
  expect(live.currentMonth).toBe("2026-11");
  expect(live.month).toBe("2026-08");
  expect(live.data).toBeUndefined();
  expect(fetch).toHaveBeenCalledWith(
    "/api/fud/dashboard?month=2026-08&today=2026-11-01",
    expect.anything(),
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(live.data).toBeNull();
  expect(live.refreshError).toBe(true);
});

test("offline restart never places yesterday's snapshot under today's date", async () => {
  vi.mocked(readSnapshot).mockResolvedValueOnce(record("2026-10-30"));
  fetch.mockRejectedValue(new TypeError("offline"));
  const { live } = start(undefined, { kind: "unavailable", reason: "transport" });
  await vi.advanceTimersByTimeAsync(0);
  expect(live.data).toBeNull();
  expect(live.refreshError).toBe(true);
});

test("a rejected resume clears the record and stops automatic reads", async () => {
  fetch.mockImplementation(async () => new Response(null, { status: 401 }));
  const { live } = start();
  window.dispatchEvent(new Event("pagehide"));
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  window.dispatchEvent(new Event("pageshow"));
  await vi.advanceTimersByTimeAsync(0);
  expect(live.data).toBeNull();
  expect(live.gmail?.status).toBeNull();
  expect(clearSnapshots).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("a restored page checks for sign-out before reading under a different session", async () => {
  const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  const { live } = start();
  window.dispatchEvent(new Event("pagehide"));
  localStorage.setItem(generationKey, "signed-out");
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  window.dispatchEvent(new Event("pageshow"));
  expect(reload).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
  expect(live.data).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

const importing: GmailStatus = {
  configured: true,
  connection: {
    emailAddress: "example@example.com",
    sources: ["bca"],
    days: 30,
    lastImportedAt: null,
    status: "importing",
    error: null,
  },
};

test("a first import pauses while hidden and loads the dashboard after the server commits", async () => {
  let checks = 0;
  fetch.mockImplementation(async (path) => {
    if (!path.endsWith("gmail")) return Response.json(record(day, 450));
    if (!checks++) return Response.json(importing);
    return Response.json({
      ...importing,
      connection: { ...importing.connection, status: "idle", lastImportedAt: Date.now() },
    });
  });
  const { live } = start(undefined, undefined, importing);
  await vi.advanceTimersByTimeAsync(5000);
  expect(fetch).toHaveBeenCalledTimes(1);
  show("hidden");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(fetch).toHaveBeenCalledTimes(1);
  show("visible");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(live.data?.spentMinor).toBe(450);
  expect(live.gmail?.status?.connection?.status).toBe("idle");
  const requests = fetch.mock.calls.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetch).toHaveBeenCalledTimes(requests);
});

test("import checks stop after an error and disposal", async () => {
  fetch.mockImplementation(async () =>
    Response.json({ ...importing, connection: { ...importing.connection, status: "error" } }),
  );
  start(undefined, undefined, importing);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetch).toHaveBeenCalledOnce();
  dispose();
  start(undefined, undefined, importing);
  dispose();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetch).toHaveBeenCalledOnce();
});

test("a stalled import switches from quick checks to the regular refresh cadence", async () => {
  fetch.mockImplementation(async (path) =>
    Response.json(path.endsWith("gmail") ? importing : record()),
  );
  start(undefined, undefined, importing);
  await vi.advanceTimersByTimeAsync(9 * 60_000);
  expect(fetch).toHaveBeenCalledTimes(16);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetch).toHaveBeenCalledTimes(18);
});

test("a visible dashboard refreshes without interaction, marks new payments and sleeps while hidden", async () => {
  const fresh = record(day, 450);
  fresh.data.transactions.unshift({ ...fresh.data.transactions[0], _id: "new-id" });
  fetch.mockImplementation(async (path) => Response.json(path.endsWith("gmail") ? gmail : fresh));
  const { live } = start();
  await vi.advanceTimersByTimeAsync(299_000);
  window.dispatchEvent(new Event("focus"));
  expect(fetch).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(live.data?.spentMinor).toBe(450);
  expect(live.unseen.has("new-id")).toBe(true);
  await vi.advanceTimersByTimeAsync(300_000);
  expect(fetch).toHaveBeenCalledTimes(4);
  show("hidden");
  await vi.advanceTimersByTimeAsync(600_000);
  expect(fetch).toHaveBeenCalledTimes(4);
  show("visible");
  expect(fetch).toHaveBeenCalledTimes(6);
});

test("a visible dashboard retries after a network failure but stops after authentication expires", async () => {
  fetch.mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(Response.json(gmail));
  const { live } = start();
  await vi.advanceTimersByTimeAsync(300_000);
  expect(live.data?.spentMinor).toBe(100);
  expect(live.refreshError).toBe(true);
  fetch.mockImplementation(async () => new Response(null, { status: 401 }));
  await vi.advanceTimersByTimeAsync(900_000);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(live.data).toBeNull();
});

test("an open Payee stays mounted while fresh data is on its way", async () => {
  const next = Promise.withResolvers<Response>();
  let reads = 0;
  fetch.mockImplementation(async (path) => {
    if (path.includes("/payee?")) return reads++ === 0 ? Response.json(payeeData()) : next.promise;
    return Response.json(path.endsWith("gmail") ? gmail : record());
  });
  const { live } = start(undefined, undefined, gmail, "https://example.com/payee?name=GRAB");
  const current = () => live.usePayee("GRAB", day);
  expect(current()).toBeUndefined();
  await vi.advanceTimersByTimeAsync(0);
  const original = current();
  expect(original?.name).toBe("GRAB");
  await vi.advanceTimersByTimeAsync(300_000);
  expect(reads).toBe(2);
  expect(current()).toBe(original);
  next.resolve(Response.json(payeeData("transport")));
  await vi.advanceTimersByTimeAsync(0);
  expect(current()?.group).toBe("transport");
});

test("Home checks a private revision, requests history only on demand and never serves its rows as a report", async () => {
  const url = new SvelteURL("https://example.com/");
  const home = {
    today: day,
    revision: "x+y",
    preferences: record().preferences,
    publicKey: null,
    data: {
      spentMinor: 8000,
      days: [{ date: day, count: 40, spentMinor: 8000 }],
      transactions: record().data.transactions.slice(0, 1),
      transfer: null,
    },
  };
  const owner = createOwner(
    {
      kind: "owner",
      owner: "first",
      now: Date.now(),
      url: url.href,
      recordPath: "home?today=" + day,
      record: { kind: "ready", data: home },
      gmail,
      payee: null,
    },
    () => url,
  );
  fetch.mockImplementation(async (path) => {
    if (path.endsWith("gmail")) return Response.json(gmail);
    if (path.includes("history?")) return Response.json(record().data.transactions);
    if (path.includes("dashboard?")) return Response.json(record());
    if (path.includes("revision=x%2By")) return Response.json({ unchanged: true });
    return Response.json({
      ...home,
      today: "2026-11-01",
      data: { ...home.data, transactions: [], spentMinor: 0, days: [] },
    });
  });
  owner.sync();
  dispose = mountOwner(owner);
  expect(fetch).not.toHaveBeenCalled();
  expect(owner.live.data).toBeUndefined();
  expect(owner.live.home?.spentMinor).toBe(8000);
  await owner.live.refresh!();
  expect(fetch).toHaveBeenCalledWith(
    "/api/fud/home?today=2026-10-31&revision=x%2By",
    expect.anything(),
  );
  expect(saveSnapshot).toHaveBeenCalledOnce();
  owner.live.requestHistory!();
  await vi.advanceTimersByTimeAsync(0);
  expect(owner.live.history).toHaveLength(2);
  expect(owner.live.home?.transactions).toHaveLength(1);
  url.search = "?section=reports";
  owner.sync();
  expect(owner.live.data).toBeUndefined();
  await vi.advanceTimersByTimeAsync(0);
  owner.sync();
  expect(owner.live.data?.transactions).toHaveLength(2);
  expect(owner.live.unseen.size).toBe(0);
  url.search = "";
  owner.sync();
  vi.setSystemTime(Date.parse("2026-10-31T17:00:00Z"));
  owner.resume(Date.now());
  expect(owner.live.home).toBeUndefined();
  await vi.advanceTimersByTimeAsync(0);
  expect(owner.live.home?.spentMinor).toBe(0);
  expect(fetch).toHaveBeenCalledWith("/api/fud/home?today=2026-11-01", expect.anything());
});

test("a delete refreshes the record whether the server answers or not, and a success drops the stored snapshots first", async () => {
  fetch.mockImplementation(async (path, init) => {
    if (path.endsWith("gmail")) return Response.json(gmail);
    if (path.endsWith("transaction/delete")) {
      const { id } = JSON.parse(String(init?.body)) as { id: string };
      if (id === "lost") throw new TypeError("offline");
      if (id === "refused") return new Response(null, { status: 500 });
      return Response.json({ deleted: true, id });
    }
    return Response.json(record());
  });
  const { live } = start();
  const reads = () => fetch.mock.calls.filter(([path]) => path.includes("dashboard?")).length;
  const base = reads();

  await expect(live.deleteTransaction("lost")).rejects.toThrow();
  expect(reads()).toBe(base + 1);
  await expect(live.deleteTransaction("refused")).rejects.toThrow();
  expect(reads()).toBe(base + 2);
  expect(dropSnapshots).not.toHaveBeenCalled();

  const order: string[] = [];
  vi.mocked(dropSnapshots).mockImplementationOnce(async () => void order.push("drop"));
  vi.mocked(saveSnapshot).mockImplementationOnce(async () => void order.push("save"));
  await live.deleteTransaction("kept");
  expect(reads()).toBe(base + 3);
  expect(dropSnapshots).toHaveBeenCalledExactlyOnceWith("first");
  expect(order).toEqual(["drop", "save"]);
});
