import { runInNewContext } from "node:vm";
import { NextRequest } from "next/server";
import { beforeEach, expect, test, vi } from "vitest";
import { GET } from "../app/callback/route";

const mocks = vi.hoisted(() => ({ complete: vi.fn() }));
vi.mock("@workos-inc/authkit-nextjs", () => ({ handleAuth: () => mocks.complete }));

beforeEach(() => {
  mocks.complete.mockReset().mockResolvedValue(new Response(null, { status: 303 }));
});

test("a PWA callback without its cookie reenters the app before WorkOS verifies the same login", async () => {
  const request = new NextRequest(
    "https://fud.example/callback?code=fixture-code&state=fixture-state",
  );
  const response = await GET(request);
  expect(response.status).toBe(200);
  expect(mocks.complete).not.toHaveBeenCalled();
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  const html = await response.text();
  const script = /<script[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!script) throw new Error("Callback resume script is missing.");
  const replace = vi.fn();
  runInNewContext(script, { URL, location: { href: request.url, replace } });
  const resumed = new URL(replace.mock.calls[0][0]);
  expect(resumed.origin).toBe("https://fud.example");
  expect(resumed.pathname).toBe("/callback");
  expect(resumed.searchParams.get("code")).toBe("fixture-code");
  expect(resumed.searchParams.get("state")).toBe("fixture-state");
  const verified = new NextRequest(resumed, {
    headers: { Cookie: "wos-auth-verifier-fixture=fixture-state" },
  });
  expect((await GET(verified)).status).toBe(303);
  expect(mocks.complete).toHaveBeenCalledExactlyOnceWith(verified);
  const stillMissing = new NextRequest(resumed);
  await GET(stillMissing);
  expect(mocks.complete).toHaveBeenLastCalledWith(stillMissing);
});

test("callbacks with a verification cookie or incomplete auth parameters still use WorkOS validation", async () => {
  for (const request of [
    new NextRequest("https://fud.example/callback?code=fixture-code&state=fixture-state", {
      headers: { Cookie: "wos-auth-verifier-fixture=fixture-state" },
    }),
    new NextRequest("https://fud.example/callback?state=fixture-state"),
    new NextRequest("https://fud.example/callback?code=fixture-code"),
  ]) {
    await GET(request);
    expect(mocks.complete).toHaveBeenLastCalledWith(request);
  }
});
