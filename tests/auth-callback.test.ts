// @vitest-environment node
import { runInNewContext } from "node:vm";
import { AuthService, getPKCECookieNameForState } from "@workos/authkit-session";
import { afterEach, expect, test, vi } from "vitest";
import { authHandle, callback, signIn } from "../src/lib/server/auth";
import { CookieStore, event, owner } from "./fixtures/server-event";

afterEach(() => vi.restoreAllMocks());

function callbackEvent(url: string, store = new CookieStore()) {
  return event(new Request(url), { cookies: store });
}

async function login(origin = "https://fud.example") {
  authHandle();
  const response = await signIn(event(new Request(`${origin}/sign-in`)));
  const location = new URL(response.headers.get("Location")!);
  const state = location.searchParams.get("state")!;
  const cookieName = getPKCECookieNameForState(state);
  const cookie = response.headers.getSetCookie().find((item) => item.startsWith(`${cookieName}=`));
  expect(cookie).toBeDefined();
  expect(decodeURIComponent(cookie!.split(";")[0].slice(cookieName.length + 1))).toBe(state);
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("Secure");
  expect(cookie).toContain("SameSite=Lax");
  return { state, location, cookieName };
}

test.each(["https://fud.example", "https://fud.monosodiums.test"])(
  "login started on %s returns to the same host with the SDK verifier",
  async (origin) => {
    const { location } = await login(origin);
    expect(location.searchParams.get("redirect_uri")).toBe(`${origin}/callback`);
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
  },
);

test("a PWA callback without its cookie reenters before SDK validation of the same login", async () => {
  const { state, cookieName } = await login();
  const complete = vi.spyOn(AuthService.prototype, "handleCallback").mockResolvedValue({
    returnPathname: "/",
    response: undefined,
    headers: undefined,
    state: undefined,
    authResponse: {
      user: owner().user!,
      accessToken: "fixture-access",
      refreshToken: "fixture-refresh",
    },
  });
  const request = callbackEvent(
    `https://fud.example/callback?${new URLSearchParams({ code: "fixture-code", state })}`,
  );
  const response = await callback(request);
  expect(response.status).toBe(200);
  expect(complete).not.toHaveBeenCalled();
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  const html = await response.text();
  const script = /<script[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!script) throw new Error("Callback resume script is missing.");
  const replace = vi.fn();
  runInNewContext(script, { URL, location: { href: request.request.url, replace } });
  const resumed = new URL(replace.mock.calls[0][0]);
  expect(resumed.origin).toBe("https://fud.example");
  expect(resumed.pathname).toBe("/callback");
  expect(resumed.searchParams.get("code")).toBe("fixture-code");
  expect(resumed.searchParams.get("state")).toBe(state);
  const cookies = new CookieStore();
  cookies.set(cookieName, state, { path: "/" });
  const verified = callbackEvent(resumed.href, cookies);
  expect((await callback(verified)).status).toBe(303);
  expect(complete).toHaveBeenCalledExactlyOnceWith(verified.request, expect.any(Response), {
    code: "fixture-code",
    state,
  });
  const stillMissing = callbackEvent(resumed.href);
  await callback(stillMissing);
  expect(complete).toHaveBeenLastCalledWith(stillMissing.request, expect.any(Response), {
    code: "fixture-code",
    state,
  });
});

test("a matching verifier bypasses reentry while incomplete and failed callbacks return a safe retry", async () => {
  const { state, cookieName } = await login();
  const cookies = new CookieStore();
  cookies.set(cookieName, state, { path: "/" });
  const complete = vi
    .spyOn(AuthService.prototype, "handleCallback")
    .mockRejectedValue(new Error("private provider detail"));
  const error = vi.spyOn(console, "error");
  const warn = vi.spyOn(console, "warn");
  for (const url of [
    `https://fud.example/callback?${new URLSearchParams({ code: "fixture-code", state })}`,
    `https://fud.example/callback?state=${encodeURIComponent(state)}`,
    "https://fud.example/callback?code=fixture-code",
    "https://fud.example/callback?error=private-provider-error",
  ]) {
    const response = await callback(callbackEvent(url, cookies));
    expect(response.headers.get("Location")).toBe("/?auth=failed");
    expect(await response.text()).toBe("");
  }
  expect(complete).toHaveBeenCalledTimes(2);
  expect(error).not.toHaveBeenCalled();
  expect(warn).not.toHaveBeenCalled();
});

test("sign-in without working WorkOS settings returns to the signed-out page", async () => {
  authHandle();
  vi.spyOn(AuthService.prototype, "createSignIn").mockRejectedValue(new Error("No API key"));
  const response = await signIn(event(new Request("https://fud.example/sign-in")));
  expect(response.status).toBe(303);
  expect(response.headers.get("Location")).toBe("/?auth=unavailable");
});
