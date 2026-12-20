// @vitest-environment node
import { captureException, setUser } from "@sentry/cloudflare";
import { wrapRequestHandler } from "@sentry/cloudflare/request";
import { expect, test } from "vitest";
import { sentryEnvironment } from "../domain/sentry";
import type { Env } from "../worker/env";
import { HttpError } from "../worker/errors";
import { GoogleError } from "../worker/google";
import { reportError, reportParseFailure, sentryOptions } from "../worker/sentry";

type Captured = Record<string, unknown> & {
  message?: string;
  level?: string;
  tags?: Record<string, string>;
  fingerprint?: string[];
  user?: Record<string, unknown>;
  exception?: { values: { value: string }[] };
};

const env = (extra: Partial<Env> = {}) =>
  ({
    APP_ORIGIN: "https://fud.example",
    SENTRY_DSN: "https://key@sentry.example/1",
    ...extra,
  }) as Env;

const sink: Captured[] = [];
const transport = () => ({
  send: async ([, items]: [unknown, [{ type: string }, unknown][]]) => {
    for (const [header, payload] of items)
      if (header.type === "event") sink.push(payload as Captured);
    return {};
  },
  flush: async () => true,
});

// Runs `work` inside the SDK the way the Worker does and returns what would leave the process.
async function sent(work: () => void | Promise<void>, config: Env = env()) {
  sink.length = 0;
  const pending: Promise<unknown>[] = [];
  await wrapRequestHandler(
    {
      options: { ...sentryOptions(config), transport, cacheClient: false },
      request: new Request("https://fud.example/home?today=2026-12-19", {
        headers: { Authorization: "Bearer secret", Cookie: "wos-session=secret" },
      }),
      context: {
        waitUntil: (promise: Promise<unknown>) => void pending.push(promise),
        passThroughOnException: () => {},
      },
    },
    async () => {
      await work();
      return new Response("ok");
    },
  );
  await Promise.all(pending);
  return [...sink];
}

test("an unexpected error reaches Sentry without request data, email text or a raw user", async () => {
  const events = await sent(() => {
    setUser({ id: "pseudonym-1", email: "ayu@example.com", ip_address: "10.0.0.1" });
    try {
      JSON.parse("Warung Tenang Sari <html>Rp 150.000 ayu@example.com</html>");
    } catch (error) {
      captureException(error);
    }
  });
  expect(events).toHaveLength(1);
  const [event] = events;
  expect(event.user).toEqual({ id: "pseudonym-1" });
  expect(event.request).toBeUndefined();
  expect(event.breadcrumbs).toBeUndefined();
  expect(event.environment).toBe("production");
  expect(JSON.stringify(event)).not.toMatch(/Warung|Tenang|150|ayu@|secret|wos-session|today=/);
  expect(event.exception?.values[0].value).toBe(
    "Unexpected token [text], [text]... is not valid JSON",
  );
});

test("an expected outcome is not reported", async () => {
  const events = await sent(() => {
    reportError(new HttpError(404, "Record not found."));
    reportError(new GoogleError("reconnect"));
  });
  expect(events).toEqual([]);
});

test("a Gmail outage and a plain bug are reported", async () => {
  const events = await sent(() => {
    reportError(new GoogleError("temporary"));
    reportError(new Error("boom"));
  });
  expect(events).toHaveLength(2);
});

test("a parse failure groups by Parser and reason as a warning", async () => {
  const events = await sent(() => {
    reportParseFailure("bca-transaction", "Missing Total Payment");
  });
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    message: "parse_failed",
    level: "warning",
    tags: { parser: "bca-transaction", reason: "Missing Total Payment" },
    fingerprint: ["bca-transaction", "Missing Total Payment"],
  });
});

test("a reason that is not a plain phrase never reaches Sentry", async () => {
  const events = await sent(() => {
    reportParseFailure("transaction-receipt", `Unexpected token 'W', "Warung Rp 150.000"... bad`);
  });
  expect(events[0].tags?.reason).toBe("other");
  expect(events[0].fingerprint).toEqual(["transaction-receipt", "other"]);
  expect(JSON.stringify(events)).not.toMatch(/Warung|150/);
});

test("without a DSN nothing is sent", async () => {
  const events = await sent(
    () => {
      captureException(new Error("boom"));
      reportParseFailure("bca-transaction", "Missing Status");
    },
    env({ SENTRY_DSN: undefined }),
  );
  expect(events).toEqual([]);
});

test("the environment follows the origin", () => {
  expect(sentryEnvironment("https://fud.monosodiums.com")).toBe("production");
  expect(sentryEnvironment("https://preview.fud.monosodiums.com")).toBe("staging");
  expect(sentryEnvironment("http://localhost:3100")).toBe("development");
  expect(sentryEnvironment("http://127.0.0.1:8787")).toBe("development");
});

test("an error names the deployed commit when the deploy set one", async () => {
  const release = "0123456789abcdef0123456789abcdef01234567";
  const [tagged] = await sent(
    () => void captureException(new Error("boom")),
    env({ SENTRY_RELEASE: release }),
  );
  expect(tagged.release).toBe(release);
  const [untagged] = await sent(() => void captureException(new Error("boom")));
  expect(untagged.release).toBeUndefined();
});
