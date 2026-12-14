// @vitest-environment happy-dom

import { act, createElement, createRoot, type Root } from "./fixtures/svelte-harness.svelte";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { Component } from "svelte";
import { renderSvelte } from "./fixtures/render-svelte";
import Dashboard from "./fixtures/DashboardHarness.svelte";
import Demo from "../src/lib/Demo.svelte";
import ShellRoot from "../src/lib/Root.svelte";
import type { Bootstrap } from "../src/lib/bootstrap";
import { defaultPreferences, type OwnerPreferences } from "../domain/preferences";
import type { GroupId } from "../domain/groups";
import type { GmailStatus } from "../domain/gmail";
import { monthData } from "./fixtures/nota";
import { payeeData } from "./fixtures/payee";

const mocks = vi.hoisted(() => ({
  snapshots: new Map<string, unknown>(),
}));
vi.mock("../app/snapshot", () => ({
  readSnapshot: async (owner: string, path: string) => mocks.snapshots.get(`${owner}:${path}`),
  saveSnapshot: async (owner: string, path: string, data: unknown) => {
    mocks.snapshots.set(`${owner}:${path}`, data);
  },
  signOut: () => {},
  generationKey: "fud.snapshot-generation",
  clearSnapshots: async () => {
    mocks.snapshots.clear();
  },
}));
vi.mock("$app/state", async () => ({
  page: (await import("./fixtures/svelte-harness.svelte")).page,
}));
vi.mock("$app/navigation", async () => ({
  goto: (await import("./fixtures/svelte-harness.svelte")).goto,
}));

let owner = "fixture-owner";
beforeAll(async () => {
  await import("../src/lib/nota/AskFud.svelte");
}, 30000);
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  owner = "fixture-owner";
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.includes("prefers-reduced-motion"),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "scrollTo").mockImplementation(() => {});
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-08T17:00:00Z"));
  localStorage.clear();
  mocks.snapshots.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/?month=2026-08");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
const mount = async (component: Component = Dashboard, url = "/?month=2026-08") => {
  window.history.replaceState(null, "", url);
  await act(async () => root.render(createElement(component)));
};
const button = (label: string) => {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (element) =>
      element.textContent?.replace(/\s+/g, " ").trim() === label ||
      element.getAttribute("aria-label") === label,
  );
  expect(found, `button ${label}`).toBeDefined();
  return found!;
};
const click = async (element: HTMLElement) => act(async () => element.click());

async function correct(label = "Transportasi") {
  const current = container.querySelector<HTMLElement>('[aria-controls="category-choices"]')!;
  if (current.getAttribute("aria-expanded") !== "true") await click(current);
  const chip = [...container.querySelectorAll<HTMLElement>("[aria-pressed]")].find(
    (element) => element.textContent?.trim() === label,
  )!;
  await click(chip);
  await click(button("Simpan"));
}

function record() {
  return {
    data: monthData(),
    trends: { today: "2026-10-09", months: [], groups: [] },
    latestEmailAt: null,
    publicKey: null,
    preferences: { ...defaultPreferences, onboarded: true },
  };
}

test("the shell renders signed-out access and accepts a second verified Owner bootstrap", async () => {
  const signedOut: Bootstrap = { kind: "signed-out" };
  expect(await renderSvelte("src/lib/Root.svelte", { bootstrap: signedOut })).toBe(
    await renderSvelte("src/lib/SignedOut.svelte"),
  );
  expect(await renderSvelte("src/lib/SignedOut.svelte")).toContain('href="/sign-in"');
  const bootstrap: Bootstrap = {
    kind: "owner",
    owner: "a-different-user",
    now: Date.now(),
    url: "/?month=2026-08",
    recordPath: "dashboard?month=2026-08&today=2026-10-09",
    record: { kind: "ready", data: record() },
    gmail: { configured: true, connection: null },
    payee: null,
  };
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const html = await renderSvelte("src/lib/Root.svelte", { bootstrap });
  expect(html.replace(/\s/g, "")).toContain("Rp600.000");
  expect(html).not.toContain("Memuat bulan ini");
  await act(async () => root.render(createElement(ShellRoot, { bootstrap })));
  expect(container.querySelector("[data-month-total]")?.textContent?.replace(/\s/g, "")).toContain(
    "Rp600.000",
  );
  expect(fetch).not.toHaveBeenCalled();
});

test("a restart shows only the Owner's saved record until the fresh response arrives", async () => {
  const response = Promise.withResolvers<Response>();
  let pending = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path === "/api/fud/gmail") return Response.json({ configured: true, connection: null });
      return pending ? (await response.promise).clone() : Response.json(record());
    }),
  );
  owner = "first";
  await act(async () => root.render(createElement(Dashboard, { owner })));
  await act(async () => root.render(null));
  pending = true;
  await act(async () => root.render(createElement(Dashboard, { owner })));
  const summary = () => container.querySelector("[data-month-total]")?.textContent;
  expect(summary()?.replace(/\s/g, "")).toContain("Rp600.000");
  owner = "second";
  await act(async () => root.render(createElement(Dashboard, { owner })));
  expect(summary()).toBe("…");
  await act(async () =>
    response.resolve(Response.json({ ...record(), data: monthData({ spentMinor: 90_000_000 }) })),
  );
  expect(summary()?.replace(/\s/g, "")).toContain("Rp900.000");
});

test("a failed refresh keeps the saved record for a network error but hides it after an authorization error", async () => {
  let failure = false;
  let unauthorized = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path === "/api/fud/gmail") return Response.json({ configured: true, connection: null });
      if (failure) throw new TypeError("offline");
      return unauthorized ? new Response(null, { status: 401 }) : Response.json(record());
    }),
  );
  owner = "first";
  await act(async () => root.render(createElement(Dashboard, { owner })));
  await act(async () => root.render(null));
  failure = true;
  await act(async () => root.render(createElement(Dashboard, { owner })));
  const summary = () => container.querySelector("[data-month-total]")?.textContent;
  expect(summary()?.replace(/\s/g, "")).toContain("Rp600.000");
  expect(container.textContent).toContain("Catatan belum dapat dimuat");
  await act(async () => root.render(null));
  failure = false;
  unauthorized = true;
  await act(async () => root.render(createElement(Dashboard, { owner })));
  expect(summary()).toBe("…");
});

test("a failed snapshot is fetched again after changing months and server outages retain it", async () => {
  let offline = false;
  let outage = false;
  const fetch = vi.fn(async (path: string) => {
    if (path === "/api/fud/gmail") return Response.json({ configured: true, connection: null });
    if (offline) throw new TypeError("offline");
    if (outage) return new Response(null, { status: 503 });
    return Response.json(record());
  });
  vi.stubGlobal("fetch", fetch);
  owner = "first";
  await act(async () => root.render(createElement(Dashboard, { owner })));
  await act(async () => root.render(null));
  offline = true;
  await act(async () => root.render(createElement(Dashboard, { owner })));
  expect(container.textContent).toContain("Catatan belum dapat dimuat");
  offline = false;
  window.history.replaceState(null, "", "/?month=2026-09");
  await act(async () => root.render(createElement(Dashboard, { owner })));
  window.history.replaceState(null, "", "/?month=2026-08");
  const before = fetch.mock.calls.filter(([path]) => path.includes("month=2026-08")).length;
  await act(async () => root.render(createElement(Dashboard, { owner })));
  expect(fetch.mock.calls.filter(([path]) => path.includes("month=2026-08"))).toHaveLength(
    before + 1,
  );
  outage = true;
  await click(button("Muat ulang"));
  expect(container.querySelector("[data-month-total]")?.textContent?.replace(/\s/g, "")).toContain(
    "Rp600.000",
  );
  expect(container.textContent).toContain("Catatan belum dapat dimuat");
});

test("refreshing a saved snapshot does not mark the first fresh transactions as new", async () => {
  let offline = false;
  let pending = false;
  const fresh = Promise.withResolvers<Response>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path === "/api/fud/gmail") return Response.json({ configured: true, connection: null });
      if (offline) throw new TypeError("offline");
      return pending ? fresh.promise : Response.json(record());
    }),
  );
  owner = "first";
  await act(async () => root.render(createElement(Dashboard, { owner })));
  await act(async () => root.render(null));
  offline = true;
  await act(async () => root.render(createElement(Dashboard, { owner })));
  offline = false;
  pending = true;
  await click(button("Muat ulang"));
  const data = record();
  const transaction = { ...data.data.transactions[0], _id: "new-transaction" };
  await act(async () =>
    fresh.resolve(
      Response.json({
        ...data,
        data: { ...data.data, transactions: [...data.data.transactions, transaction] },
      }),
    ),
  );
  expect(container.querySelector('[aria-label="Baru"]')).toBeNull();
});

test("tab changes and revisited months reuse data while Refresh and Group changes invalidate cached months", async () => {
  let version = 0;
  let pending: Promise<Response> | undefined;
  const response = () => ({
    ...record(),
    data: monthData({ spentMinor: 60_000_000 + version * 10_000_000 }),
  });
  const fetch = vi.fn(async (path: string) => {
    if (path === "/api/fud/gmail") return Response.json({ configured: true, connection: null });
    if (path.startsWith("/api/fud/payee?")) return Response.json(payeeData());
    if (path === "/api/fud/payee-group") {
      version++;
      return Response.json({ ok: true });
    }
    return pending ?? Response.json(response());
  });
  vi.stubGlobal("fetch", fetch);
  const dashboardCalls = () =>
    fetch.mock.calls.filter(([path]) => path.startsWith("/api/fud/dashboard?"));
  const gmailCalls = () => fetch.mock.calls.filter(([path]) => path === "/api/fud/gmail");
  const summary = () => container.querySelector("[data-month-total]")?.textContent;

  await mount();
  await mount(Dashboard, "/trends?month=2026-08");
  await mount(Dashboard, "/emails?month=2026-08");
  expect(dashboardCalls()).toHaveLength(1);
  expect(gmailCalls()).toHaveLength(1);
  await mount(Dashboard, "/?month=2026-09");
  await mount();
  expect(dashboardCalls()).toHaveLength(2);
  expect(gmailCalls()).toHaveLength(1);

  const beforeRefresh = summary();
  const refresh = Promise.withResolvers<Response>();
  pending = refresh.promise;
  await click(button("Muat ulang"));
  expect(summary()).toBe(beforeRefresh);
  expect(button("Memuat…").disabled).toBe(true);
  version++;
  pending = undefined;
  await act(async () => refresh.resolve(Response.json(response())));
  expect(summary()?.replace(/\s/g, "")).toContain("Rp700.000");
  expect(dashboardCalls()).toHaveLength(3);
  expect(gmailCalls()).toHaveLength(2);
  await mount(Dashboard, "/?month=2026-09");
  expect(dashboardCalls()).toHaveLength(4);
  expect(summary()?.replace(/\s/g, "")).toContain("Rp700.000");

  await mount(Dashboard, "/payee" + window.location.search + "&name=GRAB");
  await correct();
  expect(dashboardCalls()).toHaveLength(5);
  await mount();
  expect(dashboardCalls()).toHaveLength(6);
  expect(summary()?.replace(/\s/g, "")).toContain("Rp800.000");
});

test("a Group save that settles after month navigation refreshes the active month without clearing its display", async () => {
  const write = Promise.withResolvers<Response>();
  const reload = Promise.withResolvers<Response>();
  let saved = false;
  const response = (month: string) => ({
    ...record(),
    data: monthData({
      spentMinor: (month === "2026-09" ? 90_000_000 : 60_000_000) + (saved ? 10_000_000 : 0),
      transactions: [
        {
          ...monthData().transactions[0],
          occurredAt: Date.parse(`${month}-02T12:00:00+07:00`),
          direction: "debit",
          amountMinor: (month === "2026-09" ? 90_000_000 : 60_000_000) + (saved ? 10_000_000 : 0),
          group: saved ? "transport" : null,
        },
      ],
    }),
  });
  const fetch = vi.fn(async (path: string) => {
    if (path === "/api/fud/gmail") return Response.json({ configured: true, connection: null });
    if (path.startsWith("/api/fud/payee?")) return Response.json(payeeData());
    if (path === "/api/fud/payee-group") return write.promise;
    const month = new URL(path, "https://fud.example").searchParams.get("month")!;
    return saved ? reload.promise : Response.json(response(month));
  });
  vi.stubGlobal("fetch", fetch);
  const summary = () => container.querySelector("[data-month-total]")?.textContent;
  const dashboardCalls = () =>
    fetch.mock.calls.filter(([path]) => path.startsWith("/api/fud/dashboard?"));

  await mount();
  await mount(Dashboard, "/payee" + window.location.search + "&name=GRAB");
  await correct();
  await mount(Dashboard, "/?month=2026-09");
  const september = summary();
  expect(september?.replace(/\s/g, "")).toContain("Rp900.000");
  saved = true;
  await act(async () => write.resolve(Response.json({ ok: true })));
  expect(summary()).toBe(september);
  expect(dashboardCalls().at(-1)?.[0]).toContain("month=2026-09");
  await act(async () => reload.resolve(Response.json(response("2026-09"))));
  expect(summary()?.replace(/\s/g, "")).toContain("Rp1.000.000");
  expect(button("Muat ulang").disabled).toBe(false);

  fetch.mockImplementation(async (path: string) =>
    path === "/api/fud/gmail"
      ? Response.json({ configured: true, connection: null })
      : Response.json(response(new URL(path, "https://fud.example").searchParams.get("month")!)),
  );
  await mount();
  expect(summary()?.replace(/\s/g, "")).toContain("Rp700.000");
  expect(dashboardCalls()).toHaveLength(4);
});

test("manual transport failures retain the active record with an error and recover while Gmail failure leaves a successful record intact", async () => {
  let version = 0;
  let offline = false;
  let gmailOffline = false;
  let pending: Promise<Response> | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path === "/api/fud/gmail") {
        if (gmailOffline) throw new TypeError("fixture Gmail transport failure");
        return Response.json({ configured: true, connection: null });
      }
      if (offline) throw new TypeError("fixture transport failure");
      return (
        pending ??
        Response.json({
          ...record(),
          data: monthData({ spentMinor: 60_000_000 + version * 10_000_000 }),
        })
      );
    }),
  );
  const summary = () => container.querySelector("[data-month-total]")?.textContent;
  await mount();
  const snapshot = summary();
  const held = Promise.withResolvers<Response>();
  pending = held.promise;
  await click(button("Muat ulang"));
  expect(summary()).toBe(snapshot);
  expect(button("Memuat…").disabled).toBe(true);
  await act(async () => held.reject(new TypeError("fixture transport failure")));
  expect(summary()).toBe(snapshot);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Muat ulang");
  expect(button("Muat ulang").disabled).toBe(false);
  pending = undefined;
  offline = true;
  await click(button("Muat ulang"));
  expect(summary()).toBe(snapshot);
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  offline = false;
  version = 1;
  await click(button("Muat ulang"));
  expect(summary()?.replace(/\s/g, "")).toContain("Rp700.000");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  gmailOffline = true;
  version = 2;
  await click(button("Muat ulang"));
  expect(summary()?.replace(/\s/g, "")).toContain("Rp800.000");
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

test("manual fallback does not disguise auth or JSON failures as offline or borrow another month or request day", async () => {
  let fail: (() => Promise<Response>) | undefined;
  let pending: Promise<Response> | undefined;
  const fetch = vi.fn(async (path: string) => {
    if (path === "/api/fud/gmail") return Response.json({ configured: true, connection: null });
    return fail
      ? fail()
      : (pending ??
          Response.json({
            ...record(),
            data: monthData({
              spentMinor: path.includes("month=2026-09") ? 90_000_000 : 60_000_000,
            }),
          }));
  });
  vi.stubGlobal("fetch", fetch);
  const summary = () => container.querySelector("[data-month-total]")?.textContent;
  const unavailable = () => {
    expect(summary()?.replace(/\s/g, "")).not.toContain("Rp600.000");
    expect(summary()?.replace(/\s/g, "")).not.toContain("Rp900.000");
    expect(container.textContent).toContain("Catatan belum dapat dimuat");
    expect(button("Muat ulang").disabled).toBe(false);
  };
  await mount(Dashboard, "/?month=2026-09");
  await mount();
  for (const rejection of [
    ...[401, 403].map((status) => async () => new Response(null, { status })),
    async () => new Response("{"),
    async () => {
      const response = Response.json(record());
      vi.spyOn(response, "json").mockRejectedValueOnce(new TypeError("fixture decoding failure"));
      return response;
    },
  ]) {
    fail = rejection;
    await click(button("Muat ulang"));
    unavailable();
    fail = undefined;
    await click(button("Muat ulang"));
    expect(summary()?.replace(/\s/g, "")).toContain("Rp600.000");
  }
  fail = async () => new Response(null, { status: 503 });
  await click(button("Muat ulang"));
  expect(summary()?.replace(/\s/g, "")).toContain("Rp600.000");
  expect(container.textContent).toContain("Catatan belum dapat dimuat");
  expect(button("Muat ulang").disabled).toBe(false);
  fail = undefined;
  await click(button("Muat ulang"));
  const held = Promise.withResolvers<Response>();
  pending = held.promise;
  await click(button("Muat ulang"));
  pending = undefined;
  await mount(Dashboard, "/?month=2026-09");
  await act(async () => held.reject(new TypeError("fixture old-month failure")));
  expect(window.location.search).toBe("?month=2026-09");
  expect(summary()?.replace(/\s/g, "")).toContain("Rp900.000");
  expect(fetch.mock.calls.filter(([path]) => path.includes("month=2026-09"))).toHaveLength(2);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  fail = async () => {
    throw new TypeError("fixture offline");
  };
  await mount(Dashboard, "/?month=2026-07");
  unavailable();
  fail = undefined;
  await mount();
  await click(button("Muat ulang"));
  fail = async () => {
    throw new TypeError("fixture offline");
  };
  vi.mocked(Date.now).mockReturnValue(Date.parse("2026-10-09T17:00:00Z"));
  await click(button("Muat ulang"));
  unavailable();
  expect(
    fetch.mock.calls.filter(([path]) => path.startsWith("/api/fud/dashboard?")).at(-1)?.[0],
  ).toContain("today=2026-10-10");
});

test("a committed Group or End followed by transport failure stays a read error and does not restore pre-write data", async () => {
  const payment = {
    name: "FICTIONAL RENT",
    counterparty: "Fictional rent",
    currency: "IDR",
    amountMinor: 200_000_000,
    group: "rent" as const,
    lastPaidAt: Date.parse("2026-08-02T12:00:00+07:00"),
    nextDate: "2026-09-02",
  };
  for (const action of ["group", "end"]) {
    let committed = false;
    let disconnected = false;
    const write = Promise.withResolvers<Response>();
    const reload = Promise.withResolvers<Response>();
    const response = () => ({
      ...record(),
      data: monthData({
        repeating: committed ? [] : [payment],
        suggestions: committed ? [] : [{ name: "GRAB", group: "transport" }],
        transactions: monthData().transactions.map((transaction) => ({
          ...transaction,
          group: committed ? ("transport" as const) : null,
        })),
      }),
    });
    const fetch = vi.fn(async (path: string) => {
      if (path === "/api/fud/gmail") return Response.json({ configured: true, connection: null });
      if (path.startsWith("/api/fud/payee?")) return Response.json(payeeData());
      if (path === "/api/fud/payee-group" || path === "/api/fud/repeating-end")
        return write.promise;
      return disconnected ? reload.promise : Response.json(response());
    });
    vi.stubGlobal("fetch", fetch);
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount(
      Dashboard,
      action === "group" ? "/payee?name=GRAB&month=2026-08" : "/?month=2026-08&section=repeating",
    );
    if (action === "group") await correct();
    else {
      await click(button("Akhiri pembayaran rutin ke Fictional rent dalam IDR"));
      await click(button("Konfirmasi: akhiri pembayaran rutin ke Fictional rent dalam IDR"));
    }
    disconnected = true;
    committed = true;
    await act(async () => write.resolve(Response.json({ ok: true })));
    await act(async () => reload.reject(new TypeError("fixture post-write transport failure")));
    expect(container.textContent).toContain("Catatan belum dapat dimuat");
    expect(container.textContent).not.toContain("Gagal menyimpan");
    expect(container.textContent).not.toContain("Gagal mengakhiri");
    expect(
      container.querySelector('[aria-label="Akhiri pembayaran rutin ke Fictional rent dalam IDR"]'),
    ).toBeNull();
    expect(
      [...container.querySelectorAll("button")].some(
        (button) => button.textContent === "Pilih Transportasi",
      ),
    ).toBe(false);
    disconnected = false;
    await click(button("Muat ulang"));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(
      container.querySelector('[aria-label="Akhiri pembayaran rutin ke Fictional rent dalam IDR"]'),
    ).toBeNull();
    expect(
      fetch.mock.calls.filter(
        ([path]) => path === "/api/fud/payee-group" || path === "/api/fud/repeating-end",
      ),
    ).toHaveLength(1);
  }
});

test("an Owner change discards the previous Owner's cached record and held manual fallback before the next response arrives", async () => {
  owner = "owner-first";
  const nextOwner = Promise.withResolvers<Response>();
  const previousRefresh = Promise.withResolvers<Response>();
  let refreshing = false;
  let next = false;
  const fetch = vi.fn(async (path: string) => {
    if (path === "/api/fud/gmail") return Response.json({ configured: true, connection: null });
    return next
      ? nextOwner.promise
      : refreshing
        ? previousRefresh.promise
        : Response.json(record());
  });
  vi.stubGlobal("fetch", fetch);
  const first = createElement(Dashboard, { owner });
  await act(async () => root.render(first));
  expect(container.querySelector("[data-month-total]")).not.toBeNull();
  refreshing = true;
  await click(button("Muat ulang"));

  next = true;
  owner = "owner-second";
  const second = createElement(Dashboard, { owner });
  await act(async () => root.render(second));
  expect(container.querySelector("[data-month-total]")?.textContent).toBe("…");
  expect(container.textContent).toContain("Memuat bulan ini");
  await act(async () =>
    previousRefresh.reject(new TypeError("fixture prior Owner transport failure")),
  );
  expect(container.querySelector("[data-month-total]")?.textContent).toBe("…");
  await act(async () =>
    nextOwner.resolve(Response.json({ ...record(), data: monthData({ spentMinor: 90_000_000 }) })),
  );
  expect(container.querySelector("[data-month-total]")?.textContent?.replace(/\s/g, "")).toContain(
    "Rp900.000",
  );
  expect(fetch.mock.calls.filter(([path]) => path.startsWith("/api/fud/dashboard?"))).toHaveLength(
    3,
  );
});

test("a saved Group never restores stale Payee figures or actions while its refreshed read is pending", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  let group: GroupId | null = null;
  const write = Promise.withResolvers<Response>();
  let payeeRead = Promise.withResolvers<Response>();
  let holdPayee = false;
  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    if (input.startsWith("/api/fud/payee?"))
      return holdPayee ? payeeRead.promise : Response.json(payeeData(group));
    if (input === "/api/fud/payee-group") {
      group = JSON.parse(String(init?.body)).group;
      return write.promise;
    }
    return Response.json(record());
  });
  vi.stubGlobal("fetch", fetch);
  await mount(Dashboard, "/payee?name=GRAB&month=2026-08");
  expect(fetch).toHaveBeenCalledWith(
    "/api/fud/dashboard?month=2026-08&today=2026-10-09",
    expect.anything(),
  );
  expect(fetch).toHaveBeenCalledWith(
    "/api/fud/payee?name=GRAB&today=2026-10-09",
    expect.anything(),
  );
  await correct();
  expect(group).toBe("transport");
  expect(container.textContent).toContain("Menyimpan…");
  holdPayee = true;
  await act(async () => write.resolve(Response.json({ ok: true })));
  const screen = container.querySelector('[aria-label="Penerima"]')!;
  expect(screen.textContent).not.toContain("Belum dikelompokkan");
  expect(
    [...container.querySelectorAll('[role="status"]')].some((node) =>
      node.textContent?.includes("Memuat penerima"),
    ),
  ).toBe(true);
  expect(screen.querySelector('[aria-label="Pengeluaran tiap bulan"]')).toBeNull();
  expect(screen.textContent).not.toContain("Pilih Transportasi");
  expect(screen.textContent).not.toContain("Ubah");
  holdPayee = false;
  await act(async () => payeeRead.resolve(Response.json(payeeData(group))));
  expect(fetch.mock.calls.filter(([path]) => path.startsWith("/api/fud/dashboard?"))).toHaveLength(
    2,
  );
  expect(fetch.mock.calls.filter(([path]) => path.startsWith("/api/fud/payee?"))).toHaveLength(2);
  expect(screen.textContent).toContain("Ubah");
  holdPayee = true;
  payeeRead = Promise.withResolvers<Response>();
  await click(button("Muat ulang"));
  expect(screen.textContent).toContain("Memuat penerima");
  expect(fetch.mock.calls.filter(([path]) => path.startsWith("/api/fud/payee?"))).toHaveLength(3);
  await act(async () => payeeRead.reject(new TypeError("fixture Payee read failure")));
  expect(screen.textContent).toContain("Catatan belum dapat dimuat");
  expect(screen.textContent).not.toContain("Ubah");
  holdPayee = false;
  await click(button("Muat ulang"));
  expect(screen.textContent).toContain("Ubah");
  const requestCount = fetch.mock.calls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(600_000);
  });
  expect(fetch).toHaveBeenCalledTimes(requestCount);
  await mount(Dashboard, "/trends?month=2026-08");
  expect(container.querySelector("h1")?.textContent).toBe("Tren");
  expect(container.querySelector('a[aria-label="Beranda Fud"]')).not.toBeNull();
});

test("Gmail starts only on explicit consent with disclosed sources and a bounded window", async () => {
  const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
  const fetch = vi.fn(async (path: string) => {
    if (path === "/api/fud/gmail") return Response.json({ configured: true, connection: null });
    if (path === "/api/fud/gmail/connect")
      return Response.json({ url: "https://accounts.google.com/o/oauth2/v2/auth?state=opaque" });
    return Response.json(record());
  });
  vi.stubGlobal("fetch", fetch);
  await mount(Dashboard, "/emails");
  const gmailForm = button("Sambungkan Gmail").closest("form")!;
  expect(gmailForm.querySelector("input")).toBeNull();
  expect(gmailForm.textContent).toContain("30 hari");
  expect(gmailForm.textContent).toContain("KlikBCA");
  expect(button("Sambungkan Gmail").disabled).toBe(false);
  expect(assign).not.toHaveBeenCalled();
  expect(fetch.mock.calls.some(([path]) => path.endsWith("/gmail/connect"))).toBe(false);
  await act(async () =>
    gmailForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(fetch).toHaveBeenCalledWith(
    "/api/fud/gmail/connect",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ sources: ["bca", "klikbca", "grab", "apple", "receipts"], days: 30 }),
    }),
  );
  expect(assign).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?state=opaque");
  expect(container.textContent).toContain("izin baca seluruh kotak surat");
  expect(container.textContent).toContain("Isi email dibuang setelah diproses, tidak disimpan");

  fetch.mockImplementation(async () =>
    Response.json({ url: "https://evil.example/?token=private" }),
  );
  await act(async () =>
    gmailForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(assign).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain("Permintaan Gmail belum selesai");
  expect(container.textContent).not.toContain("evil.example");
});

test("Gmail errors stay private and failed Google revocation still leaves Fud disconnected", async () => {
  let status: GmailStatus = {
    configured: true,
    connection: {
      emailAddress: "fictional@example.com",
      sources: ["grab"],
      days: 90,
      lastImportedAt: null,
      status: "error",
      error: "raw private Google token",
    },
  };
  const fetch = vi.fn(async (path: string) => {
    if (path === "/api/fud/gmail") return Response.json(status);
    if (path === "/api/fud/gmail/import")
      return Response.json({ error: "raw private Google token" }, { status: 500 });
    if (path === "/api/fud/gmail/disconnect") {
      status = { configured: true, connection: null };
      return Response.json({ disconnected: true, revoked: false });
    }
    return Response.json(record());
  });
  vi.stubGlobal("fetch", fetch);
  await mount(Dashboard, "/emails?gmail=error");
  expect(container.querySelector("h1")?.textContent).toBe("Pengaturan");
  expect(container.textContent).toContain("izin baca seluruh kotak surat");
  expect(container.textContent).toContain("Isi email dibuang setelah diproses, tidak disimpan");
  expect(container.textContent).not.toContain("raw private");
  await click(button("Coba lagi"));
  expect(container.textContent).not.toContain("raw private");
  expect(container.textContent).toContain("Permintaan Gmail belum selesai");
  await click(button("Putuskan Gmail"));
  expect(container.textContent).toContain("Catatan keuanganmu tetap tersimpan");
  expect(container.textContent).toContain("pengaturan Akun Google");
  expect(button("Sambungkan Gmail").disabled).toBe(false);
});

test("demo edits survive reload, Reset restores samples, and navigation never calls private services", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await mount(Demo, "/demo");
  expect(container.querySelector("h1")?.textContent).toContain("Hari ini");
  expect(container.textContent).toContain("Lantern Gate → Maple Court");
  await mount(Demo, "/demo/payee?name=NASI%20BLOSSOM");
  expect(container.textContent).not.toContain("Kategori otomatis");
  expect(sessionStorage.getItem("fud.demo.v1")).toBeNull();
  await correct("Rekening sendiri");
  expect(sessionStorage.getItem("fud.demo.v1")).toContain('"NASI BLOSSOM","own"');
  await act(async () => root.unmount());
  root = createRoot(container);
  await mount(Demo, "/demo/payee?name=NASI%20BLOSSOM&month=2026-08");
  expect(container.textContent?.replace(/\s+/g, " ")).toContain(
    "Rekening sendiri · tidak dihitung",
  );
  for (const link of container.querySelectorAll<HTMLAnchorElement>('a[href*="month="]'))
    expect(link.getAttribute("href")).toMatch(/^\/demo(?:[/?])/);
  await mount(Demo, "/demo/trends?month=2026-08");
  expect(container.querySelector("h1")?.textContent).toBe("Tren");
  await mount(Demo, "/demo/emails");
  expect(container.querySelector("h1")?.textContent).toBe("Pengaturan");
  await mount(Demo, "/demo/settings");
  expect(container.querySelector("h1")?.textContent).toBe("Pengaturan");
  expect(container.querySelector('a[href="/sign-out"]')).toBeNull();
  await click(button("Atur ulang demo"));
  expect(sessionStorage.getItem("fud.demo.v1")).toBeNull();
  await mount(Demo, "/demo/payee?name=NASI%20BLOSSOM");
  expect(container.textContent).not.toContain("Kategori otomatis");
  expect(fetch).not.toHaveBeenCalled();
});

test("first-use consent preserves existing preferences and skips setup without connecting", async () => {
  let preferences: OwnerPreferences = { ...defaultPreferences };
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/fud/gmail") return Response.json({ configured: true, connection: null });
    if (path === "/api/fud/preferences") {
      preferences = { ...JSON.parse(String(init?.body)), onboarded: true };
      return Response.json(preferences);
    }
    return Response.json({ ...record(), preferences });
  });
  vi.stubGlobal("fetch", fetch);
  await mount();
  expect(container.querySelector("h1")?.textContent).toBe("Mulai dengan Fud");
  expect(container.querySelector("#big-threshold")).toBeNull();
  expect(container.textContent).not.toContain("Kategori pilihanmu");
  expect(container.textContent).toContain("izin baca seluruh kotak surat");
  expect(button("Sambungkan Gmail").disabled).toBe(false);
  expect(fetch.mock.calls.filter(([path]) => path === "/api/fud/preferences")).toHaveLength(0);
  await click(button("Lewati, buka Fud"));
  expect(fetch).toHaveBeenCalledWith(
    "/api/fud/preferences",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ groups: defaultPreferences.groups }),
    }),
  );
  expect(preferences.onboarded).toBe(true);
  expect(container.querySelector("[data-month-total]")).not.toBeNull();
  await mount(Dashboard, "/settings");
  expect(container.querySelector("h1")?.textContent).toBe("Pengaturan");
  expect(container.querySelector("#big-threshold")).toBeNull();
  expect(container.querySelector("input[type=checkbox]")).toBeNull();
  expect(fetch.mock.calls.filter(([path]) => path === "/api/fud/preferences")).toHaveLength(1);
  expect(fetch.mock.calls.some(([path]) => path.endsWith("/gmail/connect"))).toBe(false);
});

test("demo corrections recalculate the day and month and can be restored without setup", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const amount = () =>
    container.querySelector('[aria-label="Pengeluaran per hari"] strong')?.textContent;
  await mount(Demo, "/demo");
  expect(amount()).toBe("Rp 84.000");
  await mount(Demo, "/demo/payee?name=KOPI%20LANTERN&section=daily");
  await correct("Rekening sendiri");
  expect(amount()).toBe("Rp 36.000");
  expect(container.querySelector("[data-month-total]")?.textContent).toBe("Rp 3.149.000");
  await correct("Tebakan Fud");
  expect(amount()).toBe("Rp 84.000");
  await mount(Demo, "/demo/settings");
  await click(button("Atur ulang demo"));
  expect(sessionStorage.getItem("fud.demo.v1")).toBeNull();
  await mount(Demo, "/demo/settings?setup=1");
  expect(container.querySelector("h1")?.textContent).toBe("Mulai dengan Fud");
  expect(container.textContent).toContain("Demo memakai transaksi contoh");
  await click(button("Buka demo"));
  await mount(Demo, window.location.pathname + window.location.search);
  expect(container.querySelector("[data-month-total]")).not.toBeNull();
  expect(container.querySelector('a[href="/demo/settings?month=2026-10"]')).not.toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test.each([
  ["blocked", "Izin notifikasi diblokir"],
  ["ios", "Tambahkan ke Layar Utama"],
  ["unsupported", "Browser ini belum mendukung Web Push"],
  ["missing", "Konfigurasi notifikasi Fud belum tersedia"],
])(
  "notification control explains %s without requesting forbidden permission or sending a subscription",
  async (kind, instructions) => {
    const requestPermission = vi.fn();
    const subscribe = vi.fn();
    const registration = { pushManager: { getSubscription: vi.fn(async () => null), subscribe } };
    vi.stubGlobal("Notification", {
      permission: kind === "blocked" ? "denied" : "default",
      requestPermission,
    });
    vi.stubGlobal("PushManager", class {});
    vi.stubGlobal("navigator", {
      ...(kind === "unsupported"
        ? {}
        : {
            serviceWorker: {
              register: vi.fn(async () => registration),
              ready: Promise.resolve(registration),
            },
          }),
      userAgent: kind === "ios" ? "iPhone" : "Chrome",
      platform: "",
      maxTouchPoints: 0,
    });
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(record()));
    vi.stubGlobal("fetch", fetch);
    await mount(Dashboard, "/settings");
    const label =
      kind === "blocked"
        ? "Izin notifikasi diblokir"
        : kind === "ios"
          ? "Pasang Fud untuk notifikasi"
          : kind === "unsupported"
            ? "Dukungan notifikasi"
            : "Aktifkan notifikasi";
    expect(button(label).disabled).toBe(false);
    await click(button(label));
    expect(container.textContent?.replace(/\s+/g, " ")).toContain(instructions);
    expect(requestPermission).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
    expect(fetch.mock.calls.every(([path]) => !String(path).includes("push/"))).toBe(true);
  },
);

test("an Owner switch revokes the previous browser endpoint before Settings and the demo never checks private push state", async () => {
  const subscription = {
    endpoint: "https://push.example.invalid/previous-owner",
    unsubscribe: vi.fn(async () => true),
  };
  const requestPermission = vi.fn();
  const registration = {
    pushManager: {
      getSubscription: vi.fn(async () => subscription),
      subscribe: vi.fn(),
    },
  };
  const register = vi.fn(async () => registration);
  vi.stubGlobal("navigator", {
    serviceWorker: { register, ready: Promise.resolve(registration) },
    userAgent: "Chrome",
    platform: "",
    maxTouchPoints: 0,
  });
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", { permission: "granted", requestPermission });
  const fetch = vi.fn(async (path: string) =>
    path === "/api/fud/push/status"
      ? Response.json({ active: false })
      : Response.json({ ...record(), publicKey: "AQID" }),
  );
  vi.stubGlobal("fetch", fetch);
  await mount(Dashboard, "/");
  expect(subscription.unsubscribe).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledWith(
    "/api/fud/push/status",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    }),
  );
  await mount(Dashboard, "/settings");
  expect(button("Aktifkan notifikasi").disabled).toBe(false);
  expect(container.textContent).not.toContain("Notifikasi aktif di perangkat ini.");
  expect(subscription.unsubscribe).toHaveBeenCalledOnce();
  expect(requestPermission).not.toHaveBeenCalled();
  expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
  expect(fetch.mock.calls.some(([path]) => path === "/api/fud/push/subscribe")).toBe(false);
  fetch.mockClear();
  register.mockClear();
  await mount(Demo, "/demo/settings");
  expect(fetch).not.toHaveBeenCalled();
  expect(register).not.toHaveBeenCalled();
});

test("a failed reload check can recover through Settings without losing the saved subscription", async () => {
  const subscription = {
    endpoint: "https://push.example.invalid/device",
    unsubscribe: vi.fn(async () => true),
  };
  const requestPermission = vi.fn();
  const registration = {
    pushManager: { getSubscription: vi.fn(async () => subscription) },
  };
  vi.stubGlobal("navigator", {
    serviceWorker: {
      register: vi.fn(async () => registration),
      ready: Promise.resolve(registration),
    },
    userAgent: "Chrome",
    platform: "",
    maxTouchPoints: 0,
  });
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", { permission: "granted", requestPermission });
  let failed = true;
  const fetch = vi.fn(async (path: string) => {
    if (path === "/api/fud/ai") return Response.json({ grants: [], batches: [], mcpUrl: null });
    return path === "/api/fud/push/status"
      ? failed
        ? new Response(null, { status: 503 })
        : Response.json({ active: true })
      : Response.json({ ...record(), publicKey: "AQID" });
  });
  vi.stubGlobal("fetch", fetch);
  await mount(Dashboard, "/settings");
  expect(subscription.unsubscribe).not.toHaveBeenCalled();
  expect(button("Periksa lagi").disabled).toBe(false);
  expect(container.textContent).not.toContain("Notifikasi aktif di perangkat ini.");
  failed = false;
  await click(button("Periksa lagi"));
  expect(button("Matikan notifikasi").disabled).toBe(false);
  expect(container.textContent).toContain("Notifikasi aktif di perangkat ini.");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(requestPermission).not.toHaveBeenCalled();
  expect(subscription.unsubscribe).not.toHaveBeenCalled();
});

test("notification enable and disable preserve subscription payloads and only report device subscription state", async () => {
  const subscription = {
    endpoint: "https://push.example.invalid/device",
    toJSON: () => ({
      endpoint: "https://push.example.invalid/device",
      keys: { p256dh: "fixture-key", auth: "fixture-auth" },
    }),
    unsubscribe: vi.fn(async () => true),
  };
  const requestPermission = vi.fn(async () => "granted");
  const registration = {
    pushManager: {
      getSubscription: vi.fn(async () => null),
      subscribe: vi.fn(async () => subscription),
    },
  };
  vi.stubGlobal("navigator", {
    serviceWorker: {
      register: vi.fn(async () => registration),
      ready: Promise.resolve(registration),
    },
    userAgent: "Chrome",
    platform: "",
    maxTouchPoints: 0,
  });
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", { permission: "default", requestPermission });
  const fetch = vi.fn(async (path: string) =>
    path.includes("push/")
      ? new Response(null, { status: 204 })
      : Response.json({ ...record(), publicKey: "AQID" }),
  );
  vi.stubGlobal("fetch", fetch);
  await mount(Dashboard, "/settings");
  await click(button("Aktifkan notifikasi"));
  expect(requestPermission).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(
    "/api/fud/push/subscribe",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        endpoint: subscription.endpoint,
        p256dh: "fixture-key",
        auth: "fixture-auth",
      }),
    }),
  );
  expect(container.textContent).toContain("Notifikasi aktif di perangkat ini.");
  await click(button("Matikan notifikasi"));
  expect(fetch).toHaveBeenCalledWith(
    "/api/fud/push/unsubscribe",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    }),
  );
  expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
  expect(button("Aktifkan notifikasi")).toBeDefined();
  expect(container.textContent).not.toContain("Notifikasi aktif di perangkat ini.");
});

test("Demo keeps backfill under September payment dates and order across reload instead of October import dates", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const days = [22, 21, 20, 18, 14, 11, 9, 7, 5, 2];
  const checkMonth = (month: string, headingMonth: string, rowMonth: string) => {
    expect(
      container.querySelector<HTMLSelectElement>('[aria-label="Bulan transaksi"]')?.value,
    ).toBe(month);
    const rows = container.querySelector('[aria-label="Transaksi"]')!;
    expect(
      [...rows.querySelectorAll("h2 span:first-child")].map((heading) => heading.textContent),
    ).toEqual(days.map((day) => `${day} ${headingMonth} 2026`));
    expect(
      [...rows.querySelectorAll("[data-transaction] time")].map((time) =>
        time.textContent?.replace(/\s+/g, " ").trim(),
      ),
    ).toEqual(days.map((day) => `${day} ${rowMonth} 2026 · 12:00`));
    expect(rows.querySelectorAll("[data-transaction]")).toHaveLength(10);
    expect(rows.querySelector("[data-transaction]")?.textContent).toContain("Maple Market");
    const backfill = rows.querySelector(`#nota-demo-${month}-0`)!;
    expect(backfill.parentElement?.querySelector("h2 span:first-child")?.textContent).toBe(
      `2 ${headingMonth} 2026`,
    );
    expect(backfill.querySelector("time")?.textContent?.replace(/\s+/g, " ").trim()).toBe(
      `2 ${rowMonth} 2026 · 12:00`,
    );
    return rows.textContent;
  };
  await mount(Demo, "/demo?month=2026-09");
  const before = checkMonth("2026-09", "September", "Sep");
  const total = container.querySelector("[data-month-total]")?.textContent;
  await act(async () => root.unmount());
  root = createRoot(container);
  await mount(Demo, "/demo?month=2026-09");
  expect(checkMonth("2026-09", "September", "Sep")).toBe(before);
  expect(container.querySelector("[data-month-total]")?.textContent).toBe(total);
  await mount(Demo, "/demo?month=2026-10");
  const october = container.querySelector('[aria-label="Transaksi"]')!;
  expect(
    [...october.querySelectorAll("h2 span:first-child")].map((heading) => heading.textContent),
  ).toEqual([24, 23, 22, 21, 20, 19, 18, 5, 2].map((day) => `${day} Oktober 2026`));
  expect(october.querySelectorAll("[data-transaction]")).toHaveLength(11);
  expect(october.textContent).toContain("uang masuk");
  expect(october.querySelector("[data-transaction]")?.textContent).toContain("Kopi Lantern");
  expect(october.querySelector("#nota-demo-2026-10-0 time")?.textContent).toContain("2 Okt 2026");
  expect(fetch).not.toHaveBeenCalled();
});

test("an existing Gmail grant only expands when the Owner requests a new Google consent", async () => {
  const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
  const fetch = vi.fn(async (path: string) => {
    if (path === "/api/fud/gmail")
      return Response.json({
        configured: true,
        connection: {
          emailAddress: "sample@example.com",
          sources: ["bca"],
          days: 90,
          lastImportedAt: 1,
          status: "idle",
          error: null,
        },
      });
    if (path === "/api/fud/gmail/connect")
      return Response.json({ url: "https://accounts.google.com/o/oauth2/v2/auth?state=opaque" });
    return Response.json(record());
  });
  vi.stubGlobal("fetch", fetch);
  await mount(Dashboard, "/settings");
  expect(assign).not.toHaveBeenCalled();
  expect(fetch.mock.calls.some(([path]) => path.endsWith("/connect"))).toBe(false);
  expect(container.textContent?.replace(/\s+/g, " ")).toContain("30 hari terakhir");
  await click(button("Perluas pencarian Gmail"));
  expect(fetch).toHaveBeenCalledWith(
    "/api/fud/gmail/connect",
    expect.objectContaining({
      body: JSON.stringify({ sources: ["bca", "klikbca", "grab", "apple", "receipts"], days: 30 }),
    }),
  );
  expect(assign).toHaveBeenCalledOnce();
});

test("masked receipt assistance has its own disclosure and explicit reversible consent", async () => {
  let enabled = false;
  const fetch = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === "/api/fud/gmail")
      return Response.json({
        configured: true,
        connection: {
          emailAddress: "sample@example.com",
          sources: ["receipts"],
          days: 30,
          lastImportedAt: 1,
          status: "idle",
          error: null,
          receiptAi: { enabled, available: true, revision: enabled ? "on" : "off" },
        },
      });
    if (path === "/api/fud/gmail/receipt-ai") {
      enabled = JSON.parse(String(options?.body)).shareMaskedLayout;
      return Response.json({ saved: true });
    }
    return Response.json(record());
  });
  vi.stubGlobal("fetch", fetch);
  await mount(Dashboard, "/settings");
  const panel = button("Izinkan dan periksa ulang").closest("details")!;
  expect(panel.open).toBe(false);
  await click(panel.querySelector("summary")!);
  expect(panel.textContent?.replace(/\s+/g, " ")).toContain("DeepSeek melalui Sumopod");
  expect(enabled).toBe(false);
  await click(button("Izinkan dan periksa ulang"));
  expect(fetch).toHaveBeenCalledWith(
    "/api/fud/gmail/receipt-ai",
    expect.objectContaining({ body: JSON.stringify({ revision: "off", shareMaskedLayout: true }) }),
  );
  await click(button("Matikan AI untuk struk"));
  expect(fetch).toHaveBeenCalledWith(
    "/api/fud/gmail/receipt-ai",
    expect.objectContaining({ body: JSON.stringify({ revision: "on", shareMaskedLayout: false }) }),
  );
  expect(enabled).toBe(false);
});

test("projected Home keeps the exact headline, searches beyond visible rows and retains the draft at the AI cap", async () => {
  window.history.replaceState(null, "", "/");
  const row = {
    ...record().data.transactions[0],
    counterparty: "Pasar Sore",
    trip: undefined,
    occurredAt: Date.now(),
    amountMinor: 500000,
  };
  const bootstrap: Bootstrap = {
    kind: "owner",
    owner,
    now: Date.now(),
    url: window.location.href,
    recordPath: "home?today=2026-10-09",
    gmail: { configured: true, connection: null },
    payee: null,
    record: {
      kind: "ready",
      data: {
        today: "2026-10-09",
        revision: "abc",
        agentAvailable: true,
        askMode: "supervised",
        publicKey: null,
        preferences: { onboarded: true },
        data: {
          spentMinor: 8123000,
          days: [{ date: "2026-10-09", count: 40, spentMinor: 8123000 }],
          transactions: [row],
          transfer: null,
        },
      },
    },
  };
  const ready = Promise.withResolvers<void>();
  const fetch = vi.fn(async (path: string) => {
    if (path.endsWith("ai/chats")) return Response.json({ days: 3, threads: [], more: false });
    if (path.includes("history?")) {
      await ready.promise;
      return Response.json([row, { ...row, _id: "hidden", counterparty: "Melati" }]);
    }
    return new Response(null, { status: 429 });
  });
  vi.stubGlobal("fetch", fetch);
  await act(async () => root.render(createElement(ShellRoot, { bootstrap })));
  expect(container.querySelector("strong")?.textContent?.replace(/\s/g, "")).toBe("Rp81.230");
  expect(container.textContent).not.toContain("Melati");
  expect(fetch).not.toHaveBeenCalled();
  const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(() => {
    input.value = "Melati";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(() =>
    input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(fetch).toHaveBeenCalledOnce();
  await act(() => {
    input.value = "Mela";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    ready.resolve();
  });
  await vi.waitFor(() => expect(container.textContent).toContain("Melati"));
  await act(() => {
    input.value = "Melati";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(fetch).toHaveBeenCalledOnce();
  await click(button("Tanya AI"));
  await vi.waitFor(() => expect(container.textContent).toContain("Batas AI tercapai"), {
    timeout: 15000,
  });
  expect(container.querySelector("textarea")?.value).toBe("Melati");
  const calls = fetch.mock.calls.filter(([path]) => path.endsWith("ai/chat"));
  expect(calls).toHaveLength(1);
  const [, init] = calls[0] as unknown as [string, RequestInit];
  expect(JSON.parse(String(init.body))).toEqual({ question: "Melati", thread: null });
});
