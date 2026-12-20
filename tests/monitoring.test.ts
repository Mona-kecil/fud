import { expect, test, vi } from "vitest";
import { relayEnvelope } from "../src/lib/server/monitoring";

const dsn = "https://publickey@o4500000.ingest.us.sentry.io/4510001";
const envelope = (header: object, body = '{"type":"event"}\n{"message":"x"}\n') =>
  `${JSON.stringify(header)}\n${body}`;
const post = (body: string, headers: Record<string, string> = {}) =>
  new Request("https://fud.example/api/monitoring", { method: "POST", body, headers });

test("an envelope for our own project goes to the host in the DSN and returns Sentry's status", async () => {
  const forward = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
  const response = await relayEnvelope(
    post(envelope({ dsn, sent_at: "2026-12-19T00:00:00Z" }), {
      "X-Forwarded-For": "203.0.113.9",
      "CF-Connecting-IP": "203.0.113.9",
      Cookie: "wos-session=secret",
      Authorization: "Bearer secret",
    }),
    dsn,
    forward,
  );
  expect(response.status).toBe(200);
  const [url, init] = forward.mock.calls[0];
  expect(String(url)).toBe("https://o4500000.ingest.us.sentry.io/api/4510001/envelope/");
  // Only the content type travels. Nothing identifies the visitor.
  expect(init?.headers).toEqual({ "Content-Type": "application/x-sentry-envelope" });
  expect(new TextDecoder().decode(init?.body as Uint8Array)).toContain('"message":"x"');
});

test("the region comes from the DSN and nothing else", async () => {
  const forward = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
  const eu = "https://k@o1.ingest.de.sentry.io/77";
  await relayEnvelope(post(envelope({ dsn: eu })), eu, forward);
  expect(String(forward.mock.calls[0][0])).toBe("https://o1.ingest.de.sentry.io/api/77/envelope/");
});

test("Sentry's refusal reaches the browser unchanged", async () => {
  const forward = vi.fn<typeof fetch>(async () => new Response("slow down", { status: 429 }));
  const response = await relayEnvelope(post(envelope({ dsn })), dsn, forward);
  expect(response.status).toBe(429);
  expect(await response.text()).toBe("");
});

test("an envelope for another project is refused and never forwarded", async () => {
  const forward = vi.fn<typeof fetch>();
  for (const header of [
    { dsn: "https://other@o999.ingest.us.sentry.io/1" },
    { dsn: "https://publickey@evil.example/4510001" },
    { dsn: `${dsn}/extra` },
    {},
    { dsn: 7 },
  ])
    expect((await relayEnvelope(post(envelope(header)), dsn, forward)).status).toBe(403);
  expect((await relayEnvelope(post("not json\n{}"), dsn, forward)).status).toBe(403);
  expect((await relayEnvelope(post(""), dsn, forward)).status).toBe(403);
  expect(forward).not.toHaveBeenCalled();
});

test("a body over 200 KB is refused, whether announced or streamed", async () => {
  const forward = vi.fn<typeof fetch>();
  const large = envelope({ dsn }, "x".repeat(200 * 1024));
  expect((await relayEnvelope(post(large), dsn, forward)).status).toBe(413);
  const announced = post("{}", { "Content-Length": String(300 * 1024) });
  expect((await relayEnvelope(announced, dsn, forward)).status).toBe(413);
  const exact = envelope({ dsn }, "x".repeat(150 * 1024));
  expect((await relayEnvelope(post(exact), dsn, async () => new Response())).status).toBe(200);
  expect(forward).not.toHaveBeenCalled();
});

test("without a DSN the route does not exist, and only POST is allowed", async () => {
  const forward = vi.fn<typeof fetch>();
  expect((await relayEnvelope(post(envelope({ dsn })), undefined, forward)).status).toBe(404);
  expect((await relayEnvelope(post(envelope({ dsn })), "not a dsn", forward)).status).toBe(404);
  const get = new Request("https://fud.example/api/monitoring");
  expect((await relayEnvelope(get, dsn, forward)).status).toBe(405);
  expect(forward).not.toHaveBeenCalled();
});

test("an unreachable Sentry answers 502 and never throws", async () => {
  const response = await relayEnvelope(post(envelope({ dsn })), dsn, async () => {
    throw new Error("down");
  });
  expect(response.status).toBe(502);
});
