import { afterEach, expect, test, vi } from "vitest";
import { forward } from "../src/lib/server/gateway";
import { event } from "./fixtures/server-event";

afterEach(() => vi.unstubAllGlobals());

test("the gateway passes a known screen view and refuses anything else from a browser", async () => {
  const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ saved: true }));
  vi.stubGlobal("fetch", fetchMock);
  const send = (body: unknown) =>
    forward(
      event(
        new Request("https://fud.example/api/fud/event", {
          method: "POST",
          headers: { Origin: "https://fud.example" },
          body: JSON.stringify(body),
        }),
        { auth: { user: { id: "u" }, accessToken: "token" } as never, path: "event" },
      ),
    );
  expect((await send({ name: "screen_viewed", screen: "trends" })).status).toBe(200);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  for (const body of [
    { name: "screen_viewed", screen: "elsewhere" },
    { name: "signed_in" },
    { name: "payment_added", source: "manual", via: "app" },
    { name: "screen_viewed", screen: "home", amount: 5 },
    "text",
  ])
    expect((await send(body)).status).toBe(400);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
