import { afterEach, expect, test, vi } from "vitest";
import { loadBootstrap } from "../src/lib/server/bootstrap";
import { defaultPolicy } from "../domain/spendingPolicy";
import { defaultPreferences } from "../domain/preferences";
import { monthData } from "./fixtures/nota";
import { payeeData } from "./fixtures/payee";
import { CookieStore, event, owner } from "./fixtures/server-event";

const now = Date.parse("2026-10-09T23:00:00+07:00");
const record = () => ({
  preferences: defaultPreferences,
  data: monthData(),
  trends: { today: "2026-10-09", months: [], groups: [] },
  latestEmailAt: null,
  publicKey: null,
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function request(path: string, id = "alice") {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const cookies = new CookieStore();
  cookies.set("nota.view", "mosaic", { path: "/" });
  return event(new Request(`https://fud.example${path}`), { auth: owner(id), cookies });
}

test("an Owner receives populated server records, Gmail and direct Payee data before hydration", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (url) => {
    const path = new URL(String(url)).pathname;
    return Response.json(
      path === "/dashboard"
        ? record()
        : path === "/payee"
          ? payeeData()
          : { configured: true, connection: null },
    );
  });
  vi.stubGlobal("fetch", fetch);
  const result = await loadBootstrap(request("/payee?name=GRAB&month=2026-08"));
  expect(result.bootstrap).toMatchObject({
    kind: "owner",
    owner: "alice",
    now,
    url: "https://fud.example/payee?name=GRAB&month=2026-08",
    recordPath: "dashboard?month=2026-08&today=2026-10-09",
    record: { kind: "ready", data: { data: { transactions: expect.any(Array) } } },
    gmail: { configured: true },
    payee: { name: "GRAB", data: { name: "GRAB" } },
  });
  if (result.bootstrap.kind !== "owner" || result.bootstrap.record.kind !== "ready")
    throw new Error("Missing ready record");
  expect(result.bootstrap.record.data.data.transactions.length).toBeGreaterThan(0);
  expect(fetch.mock.calls.map(([url]) => String(url)).sort()).toEqual([
    "https://worker.example/dashboard?month=2026-08&today=2026-10-09",
    "https://worker.example/gmail",
    "https://worker.example/payee?name=GRAB&today=2026-10-09",
  ]);
  for (const [, init] of fetch.mock.calls)
    expect(init).toMatchObject({
      headers: { Authorization: "Bearer fixture-session-alice" },
      cache: "no-store",
      redirect: "manual",
    });
  expect(JSON.stringify(result)).not.toContain("fixture-session");
  expect(JSON.stringify(result)).not.toContain("fixture-sid");
});

test("tokens, session objects and email bodies in upstream extras never enter page data", async () => {
  const data = record();
  const poisoned = {
    ...data,
    accessToken: "secret-access",
    session: { refreshToken: "secret-refresh" },
    data: {
      ...data.data,
      refreshToken: "secret-refresh",
      transactions: data.data.transactions.map((row) => ({ ...row, accessToken: "secret-access" })),
    },
    emails: [
      {
        _id: "receipt",
        _creationTime: now,
        gmailMessageId: "message",
        from: "bca@bca.co.id",
        subject: "fixture",
        receivedAt: now,
        parse: { status: "unrecognized" },
        html: "secret-body",
        text: "secret-body",
      },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) =>
      Response.json(
        String(url).includes("/dashboard")
          ? poisoned
          : { configured: true, connection: null, accessToken: "secret-access" },
      ),
    ),
  );
  const result = await loadBootstrap(request("/?month=2099-12"));
  expect(result.bootstrap).toMatchObject({
    kind: "owner",
    recordPath: "dashboard?month=2026-10&today=2026-10-09",
    record: { kind: "ready" },
  });
  expect(JSON.stringify(result)).not.toContain("secret-");
  expect(JSON.stringify(result)).not.toContain("gmailMessageId");
  expect(JSON.stringify(result)).not.toContain("accessToken");
  expect(JSON.stringify(result)).not.toContain("refreshToken");
});

test.each(["home", "gmail", "payee"])(
  "an auth failure from %s returns signed-out data and no private fallback",
  async (failed) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        const path = new URL(String(url)).pathname.slice(1);
        return path === failed
          ? new Response(null, { status: 401 })
          : Response.json(
              path === "dashboard"
                ? record()
                : path === "payee"
                  ? payeeData()
                  : { configured: false, connection: null },
            );
      }),
    );
    expect(await loadBootstrap(request("/payee?name=GRAB"))).toEqual({
      bootstrap: { kind: "signed-out" },
    });
  },
);

test.each(["server", "transport", "invalid"])(
  "%s failure uses Loaded unavailable without inventing an empty record",
  async (kind) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (kind === "transport") throw new Error("private network detail");
        return kind === "server" ? new Response(null, { status: 503 }) : Response.json({});
      }),
    );
    const result = await loadBootstrap(request("/trends"));
    expect(result.bootstrap).toMatchObject({
      kind: "owner",
      record: { kind: "unavailable", reason: kind === "transport" ? "transport" : "server" },
      gmail: null,
    });
    expect(JSON.stringify(result)).not.toContain("private network");
  },
);

test("demo and signed-out pages read no private data", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await expect(loadBootstrap(request("/demo/settings"))).rejects.toMatchObject({ status: 404 });
  const demo = await loadBootstrap(
    event(new Request("http://localhost:3100/demo/settings?month=2026-08")),
  );
  expect(demo.bootstrap).toMatchObject({
    kind: "demo",
    now,
    url: "http://localhost:3100/demo/settings?month=2026-08",
  });
  const chosen = event(new Request("http://localhost:3100/demo"));
  chosen.cookies.set("demo.nota.view", "blocks", { path: "/" });
  expect((await loadBootstrap(chosen)).bootstrap).not.toHaveProperty("initialView");
  expect(await loadBootstrap(event(new Request("https://fud.example/settings")))).toEqual({
    bootstrap: { kind: "signed-out" },
  });
  expect(fetch).not.toHaveBeenCalled();
});

test("concurrent Owner loads carry only their own credentials and records", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const token = new Headers(init?.headers).get("Authorization");
      await Promise.resolve();
      return Response.json(
        String(url).includes("/home")
          ? {
              ...record(),
              data: {
                ...monthData(),
                days: [],
                transfer: null,
                rules: defaultPolicy,
                usualSpentMinor: null,
                transactions: [],
              },
              revision: "1",
              today: "2026-10-09",
              failedToday: 0,
              agentAvailable: false,
              publicKey: token?.endsWith("alice") ? "alice-key" : "bob-key",
            }
          : { configured: false, connection: null },
      );
    }),
  );
  const [alice, bob] = await Promise.all([
    loadBootstrap(request("/", "alice")),
    loadBootstrap(request("/", "bob")),
  ]);
  expect(alice.bootstrap).toMatchObject({
    owner: "alice",
    record: { data: { publicKey: "alice-key" } },
  });
  expect(bob.bootstrap).toMatchObject({ owner: "bob", record: { data: { publicKey: "bob-key" } } });
});
