import { beforeEach, expect, test, vi } from "vitest";
import { handle, isPublicPath } from "../src/hooks.server";
import { event } from "./fixtures/server-event";

const mocks = vi.hoisted(() => ({ authenticate: vi.fn(), authHandle: vi.fn() }));
vi.mock("../src/lib/server/auth", () => ({ authHandle: mocks.authHandle }));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.authenticate.mockImplementation(({ event, resolve }) => resolve(event));
  mocks.authHandle.mockReturnValue(mocks.authenticate);
});

test("public app assets bypass AuthKit while private and similar paths use it", async () => {
  const publicPaths = [
    "/icon.png?icon=fixture",
    "/mascot-hug-v1.png",
    "/mascot-sorting-v1.png",
    "/mascot-welcome-v1.png",
    "/apple-icon.png",
    "/icons/icon-192.png",
    "/icons/icon-512.png",
    "/manifest.webmanifest",
    "/sw.js",
    "/_app/immutable/app.js",
    "/privacy",
    "/terms",
    "/api/monitoring",
  ];
  const privatePaths = [
    "/",
    "/settings",
    "/payee?name=fixture",
    "/trends",
    "/demo?month=2026-10",
    "/api/fud/dashboard?month=2026-10",
    "/api/fud/payee-group",
    "/api/fud/mascot-hug-v1.png",
    "/mascot-hug-v1.png/private",
    "/mascot-hug-v1Xpng",
    "/mascot-new.png",
    "/icon.png/private",
    "/iconXpng",
    "/democracy",
    "/privacy/",
    "/privacy/private",
    "/privacyX",
    "/terms.json",
  ];
  for (const path of [...publicPaths, ...privatePaths]) {
    const request = event(new Request(`https://fud.example${path}`));
    const resolve = vi.fn(async () => new Response("fixture"));
    await handle({ event: request, resolve });
    expect(isPublicPath(request.url.pathname)).toBe(publicPaths.includes(path));
    expect(resolve).toHaveBeenCalledOnce();
    expect(request.locals.auth).toEqual({ user: null });
  }
  expect(mocks.authHandle).toHaveBeenCalledTimes(privatePaths.length);
  expect(mocks.authenticate).toHaveBeenCalledTimes(privatePaths.length);
});

test("private HTML stays signed out without a forced redirect and is never cached", async () => {
  const response = await handle({
    event: event(new Request("https://fud.example/settings")),
    resolve: async () => new Response("signed out"),
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("Location")).toBeNull();
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
});

test.each(["/privacy", "/terms"])(
  "%s renders for a signed-out visitor without AuthKit and is never cached",
  async (path) => {
    const response = await handle({
      event: event(new Request(`https://fud.example${path}`)),
      resolve: async () => new Response("legal"),
    });
    expect(mocks.authHandle).not.toHaveBeenCalled();
    expect(response.status).toBe(200);
    expect(response.headers.get("Location")).toBeNull();
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  },
);

test("sign-out cannot be undone by AuthKit appending a refreshed session after the route", async () => {
  mocks.authenticate.mockImplementation(async ({ event, resolve }) => {
    const response = await resolve(event);
    response.headers.append("Set-Cookie", "wos-session=fixture-refreshed; Path=/; HttpOnly");
    return response;
  });
  const request = event(new Request("https://fud.example/sign-out"));
  const response = await handle({
    event: request,
    resolve: async () =>
      new Response(null, {
        status: 303,
        headers: { Location: "/", "Set-Cookie": "wos-session=; Path=/; Max-Age=0; HttpOnly" },
      }),
  });
  expect(response.headers.getSetCookie()).toEqual(["wos-session=; Path=/; Max-Age=0; HttpOnly"]);
});

test.each(["/sign-in", "/callback?code=fixture&state=fixture"])(
  "%s cannot refresh a previous Owner over the authentication route's cookies",
  async (path) => {
    mocks.authenticate.mockImplementation(async ({ event, resolve }) => {
      const response = await resolve(event);
      response.headers.append("Set-Cookie", "wos-session=previous-owner; Path=/; HttpOnly");
      return response;
    });
    const response = await handle({
      event: event(new Request(`https://fud.example${path}`)),
      resolve: async () =>
        new Response(null, {
          status: 303,
          headers: { Location: "/", "Set-Cookie": "wos-session=new-owner; Path=/; HttpOnly" },
        }),
    });
    expect(mocks.authenticate).not.toHaveBeenCalled();
    expect(response.headers.getSetCookie()).toEqual(["wos-session=new-owner; Path=/; HttpOnly"]);
  },
);
