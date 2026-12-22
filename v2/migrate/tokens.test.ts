// V1's Gmail connections carry over with their tokens, so V2 must open what V1's own code
// sealed, after the migration moved it.
import { Effect } from "effect";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { beginGmail, finishGmail } from "../../worker/gmail.ts";
import { CurrentOwner } from "../core/services.ts";
import { googleGmail } from "../ingest/gmail.ts";
import { makeD1Mailboxes } from "../store/d1/mailboxes.ts";
import { planDump } from "./plan.ts";
import { bindingQuery, readRaw } from "./read.ts";
import { ALICE, openWorlds, type Worlds } from "./testing.ts";
import { decodeDump } from "./v1.ts";
import { writePlans } from "./write.ts";

const scope = "https://www.googleapis.com/auth/gmail.readonly";
const encryptionKey = Buffer.alloc(32, 7).toString("base64url");

let worlds: Worlds;
beforeAll(async () => {
  worlds = await openWorlds();
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await worlds.dispose();
});

test("a connection V1 made opens in V2", async () => {
  const refreshed: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === "gmail.googleapis.com")
      return Response.json({ emailAddress: "kotak@contoh.test" });
    const form = new URLSearchParams(String(init?.body));
    if (form.get("grant_type") === "refresh_token") refreshed.push(form.get("refresh_token")!);
    return Response.json({
      access_token: "access-v1",
      refresh_token: "refresh-v1",
      expires_in: 3600,
      token_type: "Bearer",
      scope,
    });
  });

  const env = {
    DB: worlds.v1,
    JOBS: { send: async () => {} },
    APP_ORIGIN: "https://app.test",
    GMAIL_REDIRECT_URI: "https://app.test/api/fud/gmail/callback",
    GMAIL_CLIENT_ID: "client",
    GMAIL_CLIENT_SECRET: "secret",
    TOKEN_ENCRYPTION_KEY: encryptionKey,
  } as unknown as Parameters<typeof beginGmail>[0];
  const owner = { userId: ALICE, sessionId: "session" } as Parameters<typeof beginGmail>[1];
  const { url } = await beginGmail(env, owner, { sources: ["bca"], days: 30 });
  await finishGmail(env, owner, { code: "code", state: new URL(url).searchParams.get("state")! });

  const dump = decodeDump(
    await readRaw(bindingQuery(worlds.v1), { tokens: true, asOf: Date.now() }),
  );
  await writePlans(worlds.v2, planDump(dump));

  const gmail = googleGmail({
    fetch: (to, init) => fetch(to, init),
    clientId: "client",
    clientSecret: "secret",
    encryptionKey,
  });
  const asOwner = <A, E>(effect: Effect.Effect<A, E, CurrentOwner>) =>
    Effect.runPromise(effect.pipe(Effect.provideService(CurrentOwner, { id: ALICE })));
  const mailbox = (await asOwner(makeD1Mailboxes(worlds.v2).find()))!;

  // Still fresh: the access token V1 stored.
  expect(await asOwner(gmail.authorize(mailbox.tokens, mailbox.connectionId))).toEqual({
    token: "access-v1",
    sealed: null,
  });
  // An hour on, V2 refreshes with the refresh token V1 stored.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * 3_600_000 });
  const renewed = await asOwner(gmail.authorize(mailbox.tokens, mailbox.connectionId));
  vi.useRealTimers();
  expect(renewed.sealed).not.toBeNull();
  expect(refreshed).toEqual(["refresh-v1"]);
});
