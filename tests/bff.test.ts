import { applyMigrations } from "../scripts/local-schema.mjs";
import { Miniflare } from "miniflare";
import { event, CookieStore } from "./fixtures/server-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { forward } from "../src/lib/server/gateway";
import { signOut as signOutHandler } from "../src/lib/server/sign-out";
import { Ledger } from "../worker/ledger";

const mocks = vi.hoisted(() => ({ withAuth: vi.fn(), signOut: vi.fn() }));
vi.mock("../src/lib/server/auth", () => ({ endSession: mocks.signOut }));
let cookieHeaders: Headers;
let cookieStore: CookieStore;
beforeEach(() => {
  cookieHeaders = new Headers();
  cookieStore = new CookieStore(cookieHeaders);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
const context = (path: string) => path;
async function GET(request: Request, path: string) {
  const auth = await mocks.withAuth();
  return forward(event(request, { auth, path, cookies: cookieStore }));
}
const POST = GET;
async function signOut() {
  return signOutHandler(
    event(new Request("https://fud.example/sign-out"), {
      auth: await mocks.withAuth(),
      cookies: cookieStore,
    }),
  );
}

test("browser identity headers and arbitrary paths cannot escape the cookie-authenticated BFF route set", async () => {
  mocks.withAuth.mockResolvedValue({ user: { id: "cookie-user" }, accessToken: "cookie-token" });
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  const inputHeaders = {
    Authorization: "Bearer attacker",
    "X-User-Id": "other",
    Cookie: "private",
    Origin: "https://fud.example",
  };
  const response = await GET(
    new Request(
      "https://fud.example/api/fud/dashboard?month=2026-08&today=2026-10-09&url=https://evil.example&userId=other",
      { headers: inputHeaders },
    ),
    context("dashboard"),
  );
  const [url, init] = fetch.mock.calls[0];
  expect(String(url)).toBe("https://worker.example/dashboard?month=2026-08&today=2026-10-09");
  expect(init).toMatchObject({
    method: "GET",
    headers: { Authorization: "Bearer cookie-token" },
    cache: "no-store",
    redirect: "manual",
  });
  expect(init?.headers).not.toHaveProperty("X-User-Id");
  expect(init?.headers).not.toHaveProperty("Cookie");
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  for (const path of ["https://evil.example", "receive", "gmail/callback", "dashboard"]) {
    expect(
      (
        await POST(
          new Request(`https://fud.example/api/fud/${path}`, {
            method: "POST",
            headers: inputHeaders,
            body: "{}",
          }),
          context(path),
        )
      ).status,
    ).toBe(404);
  }
  for (const origin of ["https://evil.example", "https://fud.example.evil", "null"]) {
    expect(
      (
        await POST(
          new Request("https://fud.example/api/fud/payee-group", {
            method: "POST",
            headers: { Origin: origin },
            body: "{}",
          }),
          context("payee-group"),
        )
      ).status,
    ).toBe(403);
  }
  expect(
    (
      await POST(
        new Request("https://fud.example/api/fud/payee-group", { method: "POST", body: "{}" }),
        context("payee-group"),
      )
    ).status,
  ).toBe(403);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(
    (
      await POST(
        new Request("https://fud.example/api/fud/payee-group", {
          method: "POST",
          headers: inputHeaders,
          body: "x".repeat(8193),
        }),
        context("payee-group"),
      )
    ).status,
  ).toBe(413);
  expect(fetch).toHaveBeenCalledTimes(1);
  for (const path of [
    "preferences",
    "payee-group",
    "repeating-end",
    "push/subscribe",
    "push/unsubscribe",
    "gmail/connect",
    "gmail/import",
    "gmail/receipt-ai",
    "gmail/disconnect",
  ]) {
    expect(
      (
        await POST(
          new Request(`https://fud.example/api/fud/${path}`, {
            method: "POST",
            headers: inputHeaders,
            body: path.startsWith("push/")
              ? JSON.stringify({ endpoint: "https://push.example.com/fixture" })
              : "{}",
          }),
          context(path),
        )
      ).status,
      path,
    ).toBe(200);
    expect(String(fetch.mock.lastCall?.[0])).toBe(`https://worker.example/${path}`);
  }
  const body = JSON.stringify({ groups: ["food", "transport"] });
  await POST(
    new Request("https://fud.example/api/fud/preferences", {
      method: "POST",
      headers: inputHeaders,
      body,
    }),
    context("preferences"),
  );
  expect(fetch.mock.lastCall?.[1]).toMatchObject({
    method: "POST",
    body,
    headers: { Authorization: "Bearer cookie-token", "Content-Type": "application/json" },
  });
  expect(
    (await GET(new Request("https://fud.example/api/fud/preferences"), context("preferences")))
      .status,
  ).toBe(404);
  mocks.withAuth.mockResolvedValue({ user: null });
  expect(
    (await GET(new Request("https://fud.example/api/fud/gmail"), context("gmail"))).status,
  ).toBe(401);
});

test("push cookies bind consent to the signed-in Owner and logout removes only this endpoint with a retry on failure", async () => {
  const runtime = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('fixture')}}",
    compatibilityDate: "2026-07-30",
    d1Databases: ["DB"],
  });
  try {
    const db = await runtime.getD1Database("DB");
    await applyMigrations(db);
    let owner = "alice";
    let failRemoval = false;
    mocks.withAuth.mockImplementation(async () => ({
      user: { id: owner },
      accessToken: `fixture-${owner}`,
    }));
    const subscription = {
      endpoint: "https://push.example.com/shared",
      p256dh: "fixture-key",
      auth: "fixture-auth",
    };
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const token = new Headers(init?.headers).get("Authorization");
      const userId =
        token === "Bearer fixture-alice" ? "alice" : token === "Bearer fixture-bob" ? "bob" : null;
      if (!userId) return new Response(null, { status: 401 });
      const ledger = new Ledger(db, userId);
      if (new URL(String(input)).pathname === "/push/subscribe") {
        expect(init?.body).toBe(JSON.stringify(subscription));
        await ledger.subscribe(subscription);
      } else if (failRemoval)
        return Response.json({ error: "private fixture detail" }, { status: 500 });
      else {
        expect(init?.body).toBe(JSON.stringify({ endpoint: subscription.endpoint }));
        await ledger.unsubscribe(subscription.endpoint);
      }
      return Response.json({ saved: true });
    });
    vi.stubGlobal("fetch", fetch);
    for (const userId of ["alice", "bob"])
      await new Ledger(db, userId).subscribe({
        ...subscription,
        endpoint: `https://push.example.com/${userId}`,
      });
    const call = (path: string) =>
      POST(
        new Request(`https://fud.example/api/fud/push/${path}`, {
          method: "POST",
          headers: { Origin: "https://fud.example" },
          body: JSON.stringify(
            path === "subscribe" ? subscription : { endpoint: subscription.endpoint },
          ),
        }),
        context(`push/${path}`),
      );
    const rows = async () =>
      (
        await db
          .prepare("SELECT userId, endpoint FROM pushSubscriptions ORDER BY userId, endpoint")
          .all()
      ).results;

    expect((await call("subscribe")).status).toBe(200);
    expect(await (await call("status")).json()).toEqual({ active: true });
    expect(fetch).toHaveBeenCalledOnce();
    expect(cookieHeaders.getSetCookie()).toHaveLength(2);
    for (const cookie of cookieHeaders.getSetCookie()) {
      expect(cookie).toContain("Path=/");
      expect(cookie).toContain("Secure");
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=lax");
    }
    owner = "bob";
    expect(await (await call("status")).json()).toEqual({ active: false });
    expect(fetch).toHaveBeenCalledOnce();
    expect((await call("subscribe")).status).toBe(200);
    expect(await rows()).toEqual([
      { userId: "alice", endpoint: "https://push.example.com/alice" },
      { userId: "bob", endpoint: "https://push.example.com/bob" },
      { userId: "bob", endpoint: subscription.endpoint },
    ]);
    owner = "alice";
    await call("unsubscribe");
    expect(cookieStore.get("__Host-fud-push-owner")?.value).toBe("bob");
    owner = "bob";
    expect(await (await call("status")).json()).toEqual({ active: true });
    failRemoval = true;
    const failed = await signOut();
    expect(failed?.status).toBe(503);
    expect(await failed?.text()).toContain("coba keluar lagi");
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(cookieStore.get("__Host-fud-push-endpoint")?.value).toBe(subscription.endpoint);
    expect(await rows()).toHaveLength(3);
    failRemoval = false;
    mocks.signOut.mockImplementation(async () => {
      expect(await rows()).toEqual([
        { userId: "alice", endpoint: "https://push.example.com/alice" },
        { userId: "bob", endpoint: "https://push.example.com/bob" },
      ]);
    });
    await signOut();
    expect(fetch.mock.lastCall?.[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ endpoint: subscription.endpoint }),
      headers: { Authorization: "Bearer fixture-bob", "Content-Type": "application/json" },
      cache: "no-store",
      redirect: "manual",
    });
    expect(mocks.signOut).toHaveBeenCalledOnce();
    expect(cookieStore.get("__Host-fud-push-endpoint")?.value).toBe("");
    expect(await (await call("status")).json()).toEqual({ active: false });
  } finally {
    await runtime.dispose();
  }
}, 30_000);

test("OAuth codes never reach the Worker URL or browser redirect and upstream errors stay private", async () => {
  mocks.withAuth.mockResolvedValue({ user: { id: "cookie-user" }, accessToken: "session-token" });
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ connected: true }));
  vi.stubGlobal("fetch", fetch);
  const request = new Request(
    "https://fud.example/api/fud/gmail/callback?code=secret-code&state=secret-state&error_description=private-detail",
  );
  const response = await GET(request, context("gmail/callback"));
  expect(String(fetch.mock.calls[0][0])).toBe("https://worker.example/gmail/callback");
  expect(fetch.mock.calls[0][1]).toMatchObject({
    method: "POST",
    body: JSON.stringify({ code: "secret-code", state: "secret-state" }),
    headers: { Authorization: "Bearer session-token", "Content-Type": "application/json" },
  });
  expect(response.status).toBe(303);
  expect(response.headers.get("Location")).toBe("/");
  expect(await response.text()).toBe("");
  fetch.mockImplementation(async () =>
    Response.json({ error: "Google private token detail" }, { status: 400 }),
  );
  const failed = await GET(
    new Request("https://fud.example/api/fud/gmail/callback?state=s&error=access_denied"),
    context("gmail/callback"),
  );
  expect(failed.headers.get("Location")).toBe("/settings?gmail=error");
  expect(fetch.mock.lastCall?.[1]?.body).toBe(
    JSON.stringify({ state: "s", error: "access_denied" }),
  );
  const apiError = await GET(new Request("https://fud.example/api/fud/gmail"), context("gmail"));
  expect(await apiError.text()).not.toContain("Google private");
  mocks.withAuth.mockResolvedValue({ user: null });
  expect((await GET(request, context("gmail/callback"))).headers.get("Location")).toBe(
    "/settings?gmail=error",
  );
});

test("upstream redirects are rejected without following them or exposing their destination", async () => {
  mocks.withAuth.mockResolvedValue({ user: { id: "cookie-user" }, accessToken: "fixture-token" });
  const fetch = vi.fn<typeof globalThis.fetch>(
    async () =>
      new Response(null, { status: 302, headers: { Location: "https://other.example/private" } }),
  );
  vi.stubGlobal("fetch", fetch);
  const response = await GET(new Request("https://fud.example/api/fud/gmail"), context("gmail"));
  expect(response.status).toBe(502);
  expect(response.headers.get("Location")).toBeNull();
  expect(await response.text()).not.toContain("other.example");
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
});

test("the BFF forwards progress before completion and chat decodes split UTF-8", async () => {
  const { ask } = await import("../app/data");
  mocks.withAuth.mockResolvedValue({ user: { id: "alice" }, accessToken: "fixture-token" });
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      writer = c;
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () => new Response(stream, { headers: { "Content-Type": "application/x-ndjson" } }),
    ),
  );
  const response = await POST(
    new Request("https://fud.example/api/fud/ai/chat", {
      method: "POST",
      headers: { Origin: "https://fud.example" },
      body: "{}",
    }),
    "ai/chat",
  );
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response),
  );
  const progress = vi.fn();
  const result = ask("Tanya", null, progress);
  const encoder = new TextEncoder();
  writer.enqueue(encoder.encode('{"type":"progress","step":{"kind":"query"}}\n'));
  await vi.waitFor(() => expect(progress).toHaveBeenCalledWith({ kind: "query" }));
  const chunk = encoder.encode('{"type":"done","thread":"x","turn":{"question":"Ω"}}\n');
  writer.enqueue(chunk.slice(0, chunk.indexOf(206) + 1));
  writer.enqueue(chunk.slice(chunk.indexOf(206) + 1));
  writer.close();
  expect(await result).toMatchObject({ turn: { question: "Ω" } });
});
