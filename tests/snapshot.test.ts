// @vitest-environment happy-dom

import { afterEach, expect, test, vi } from "vitest";
import type { MouseEvent } from "react";
import { IDBFactory } from "fake-indexeddb";
import { readSnapshot, signOut } from "../app/snapshot";
import { defaultPreferences } from "../domain/preferences";
import { monthData } from "./fixtures/nota";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("opening the sign-out context menu does not clear stored records", () => {
  const open = vi.fn();
  vi.stubGlobal("indexedDB", { open });
  signOut({ button: 2 } as MouseEvent<HTMLAnchorElement>);
  expect(open).not.toHaveBeenCalled();
});

test("an IndexedDB open that never responds cannot hold the dashboard forever", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("indexedDB", { open: () => ({}) });
  const result = readSnapshot("owner", "dashboard?month=2026-10");
  const assertion = expect(result).rejects.toThrow("Snapshot storage timed out");
  await vi.advanceTimersByTimeAsync(1500);
  await assertion;
});

test("a stalled IndexedDB transaction is aborted instead of blocking a snapshot read", async () => {
  vi.resetModules();
  localStorage.clear();
  vi.useFakeTimers();
  const abort = vi.fn();
  const transaction = { abort, objectStore: () => ({ get: () => ({}) }) };
  const request = {
    result: { transaction: () => transaction, close: vi.fn() },
    onsuccess: () => {},
    onerror: () => {},
    onupgradeneeded: () => {},
  };
  vi.stubGlobal("indexedDB", {
    open: () => {
      setTimeout(() => request.onsuccess(), 0);
      return request;
    },
  });
  const { readSnapshot } = await import("../app/snapshot");
  const assertion = expect(readSnapshot("owner", "dashboard?month=2026-10")).rejects.toThrow(
    "Snapshot storage timed out",
  );
  await vi.advanceTimersByTimeAsync(1501);
  await assertion;
  expect(abort).toHaveBeenCalledOnce();
});

test("snapshots stay Owner-scoped, keep the current and recent months, and clear on sign-out", async () => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  localStorage.clear();
  const { readSnapshot, saveSnapshot, clearSnapshots } = await import("../app/snapshot");
  const data = {
    data: monthData(),
    trends: { today: "2026-10-09", months: [], groups: [] },
    emails: [],
    latestEmailAt: null,
    publicKey: null,
    preferences: { ...defaultPreferences, onboarded: true },
  };
  const path = (month: string) => `dashboard?month=${month}&today=2026-10-09`;
  await saveSnapshot("first", path("2026-10"), data);
  await saveSnapshot("first", path("2026-08"), data);
  await saveSnapshot("first", path("2026-09"), data);
  await saveSnapshot("second", path("2026-08"), data);
  expect(await readSnapshot("first", path("2026-10"))).toEqual(data);
  expect(await readSnapshot("first", path("2026-09"))).toEqual(data);
  expect(await readSnapshot("first", path("2026-08"))).toBeUndefined();
  expect(await readSnapshot("second", path("2026-08"))).toEqual(data);
  await clearSnapshots();
  vi.resetModules();
  const afterSignOut = await import("../app/snapshot");
  expect(await afterSignOut.readSnapshot("first", path("2026-10"))).toBeUndefined();
  expect(await afterSignOut.readSnapshot("second", path("2026-08"))).toBeUndefined();
});
