import { expect, test, vi } from "vitest";
import { handleError } from "../src/hooks.client";

const mocks = vi.hoisted(() => {
  vi.stubGlobal("location", { origin: "https://fud.example" });
  return { captureException: vi.fn() };
});
vi.mock("@sentry/browser", () => ({ captureException: mocks.captureException, init: vi.fn() }));
vi.mock("$app/env/public", () => ({ PUBLIC_SENTRY_DSN: "https://key@sentry.example/1" }));

const event = { url: new URL("https://fud.example/sign-in"), params: {}, route: { id: null } };

test("a link to a server route is not reported as an error, but a crash is", async () => {
  // The client router raises this 404 for /sign-in, then lets the browser load the page.
  await handleError({ kind: "framework", error: { status: 404, message: "Not Found" }, event });
  expect(mocks.captureException).not.toHaveBeenCalled();

  const crash = new Error("crash");
  await handleError({ kind: "unknown", error: crash, event });
  expect(mocks.captureException).toHaveBeenCalledExactlyOnceWith(crash);
});
