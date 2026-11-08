import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { Miniflare, createFetchMock } from "miniflare";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { sessionEncryption } from "@workos/authkit-session";
import { experimental_readRawConfig } from "wrangler";

const output = resolve(".verify/web-platform");
await mkdir(output, { recursive: true });
execFileSync(
  "pnpm",
  ["exec", "wrangler", "deploy", "--config", "wrangler.web.jsonc", "--dry-run", "--outdir", output],
  { stdio: "pipe" },
);

const password = "fixture-password-at-least-thirty-two-characters";
const clientId = "client_fixture";
const { privateKey, publicKey } = await generateKeyPair("RS256");
const key = { ...(await exportJWK(publicKey)), kid: "fixture-key", alg: "RS256", use: "sig" };
const remote = createFetchMock();
remote.disableNetConnect();
remote
  .get("https://api.workos.com")
  .intercept({ path: `/sso/jwks/${clientId}` })
  .reply(200, { keys: [key] })
  .persist();
let denied = false;
let privateReads = 0;
const sessions = new Map();

function user(id) {
  return {
    object: "user",
    id,
    email: `${id}@example.test`,
    emailVerified: true,
    firstName: null,
    lastName: null,
    profilePictureUrl: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    externalId: null,
    lastSignInAt: null,
    metadata: {},
    locale: null,
  };
}
async function token(id, seconds = 3600) {
  return new SignJWT({ sid: `session-${id}`, client_id: clientId })
    .setProtectedHeader({ alg: "RS256", kid: key.kid })
    .setSubject(id)
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + seconds)
    .sign(privateKey);
}
async function cookie(id, seconds) {
  const accessToken = await token(id, seconds);
  const session = { user: user(id), accessToken, refreshToken: `fixture-refresh-${id}` };
  sessions.set(id, session);
  return `wos-session=${encodeURIComponent(await sessionEncryption.sealData(session, { password, ttl: 0 }))}`;
}
function record(id) {
  const transaction = {
    _id: "transaction",
    _creationTime: 0,
    counterparty: `SSR FIXTURE ${id.toUpperCase()} CAFE`,
    occurredAt: Date.now(),
    amountMinor: 10000,
    currency: "IDR",
    direction: "debit",
    group: "food",
    big: false,
  };
  return {
    preferences: { bigThresholdMinor: 80000000, groups: ["food"], onboarded: true },
    data: {
      spentMinor: 10000,
      everydayMinor: 10000,
      bigMinor: 0,
      normalMinor: null,
      pace: { everydayMinor: [10000], normalMinor: null },
      repeating: [],
      groups: [],
      transactions: [transaction],
      ungroupedPayees: 0,
      earliestMonth: "2026-01",
      suggestions: [],
      against: [],
    },
    trends: { today: "2026-11-08", months: [], groups: [] },
    emails: [],
    latestEmailAt: null,
    publicKey: null,
    accessToken: "fixture-upstream-secret",
  };
}
for (const id of ["alice", "bob"]) {
  const cookieValue = await cookie(id);
  sessions.get(id).cookie = cookieValue;
  remote
    .get("https://worker.example")
    .intercept({
      path: /^\/dashboard\?/,
      headers: { authorization: `Bearer ${sessions.get(id).accessToken}` },
    })
    .reply(() => {
      privateReads += 1;
      return {
        statusCode: denied ? 403 : 200,
        data: JSON.stringify(record(id)),
        responseOptions: { headers: { "content-type": "application/json" } },
      };
    })
    .persist();
}
remote
  .get("https://worker.example")
  .intercept({ path: "/gmail" })
  .reply(() => {
    privateReads += 1;
    return {
      statusCode: 200,
      data: JSON.stringify({ configured: false, connection: null }),
      responseOptions: { headers: { "content-type": "application/json" } },
    };
  })
  .persist();

const freshSession = sessions.get("alice");
let codeOwner = "alice";
let authentications = 0;
remote
  .get("https://api.workos.com")
  .intercept({ path: "/user_management/authenticate", method: "POST" })
  .reply(() => {
    authentications += 1;
    const session = codeOwner === "alice" ? freshSession : sessions.get(codeOwner);
    return {
      statusCode: 200,
      data: JSON.stringify({
        user: {
          ...session.user,
          email_verified: true,
          first_name: null,
          last_name: null,
          profile_picture_url: null,
          created_at: session.user.createdAt,
          updated_at: session.user.updatedAt,
        },
        access_token: session.accessToken,
        refresh_token: session.refreshToken,
      }),
      responseOptions: { headers: { "content-type": "application/json" } },
    };
  })
  .persist();

const runtime = new Miniflare({
  modules: [{ type: "ESModule", path: resolve(output, "_worker.js") }],
  compatibilityDate: "2026-07-30",
  compatibilityFlags: ["nodejs_compat"],
  bindings: {
    WORKOS_CLIENT_ID: clientId,
    WORKOS_API_KEY: "sk_test_fixture",
    WORKOS_COOKIE_PASSWORD: password,
    WORKOS_REDIRECT_URI: "https://fud.example/callback",
    FUD_API_URL: "https://worker.example",
  },
  serviceBindings: { ASSETS: () => new Response(null, { status: 404 }) },
  fetchMock: remote,
});

try {
  for (const path of ["/", "/settings", "/demo", "/demo/emails"]) {
    const response = await runtime.dispatchFetch(`https://fud.example${path}`);
    assert.equal(response.status, 200, `${path} must render without redirecting to WorkOS`);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    await response.text();
  }
  assert.equal(privateReads, 0, "Public pages must not read private records");
  const signedIn = await runtime.dispatchFetch("https://preview.fud.example/sign-in", {
    redirect: "manual",
  });
  assert.equal(signedIn.status, 302);
  const signInUrl = new URL(signedIn.headers.get("location"));
  assert.equal(signInUrl.searchParams.get("redirect_uri"), "https://preview.fud.example/callback");
  assert(
    signedIn.headers.getSetCookie().some((value) => value.startsWith("wos-auth-verifier-")),
    "SDK PKCE cookie must be set on Cloudflare",
  );
  const callbackUrl = new URL("https://preview.fud.example/callback");
  callbackUrl.searchParams.set("code", "fixture-code");
  callbackUrl.searchParams.set("state", signInUrl.searchParams.get("state"));
  const reentry = await runtime.dispatchFetch(callbackUrl, { redirect: "manual" });
  assert.equal(reentry.status, 200);
  assert.equal(reentry.headers.get("referrer-policy"), "no-referrer");
  assert(
    (await reentry.text()).includes('searchParams.set("resume", "1")'),
    "Missing SDK verifier must reenter the first-party app",
  );
  callbackUrl.searchParams.set("resume", "1");
  const completed = await runtime.dispatchFetch(callbackUrl, {
    redirect: "manual",
    headers: {
      Cookie: signedIn.headers
        .getSetCookie()
        .map((value) => value.split(";")[0])
        .join("; "),
    },
  });
  assert.equal(completed.status, 303);
  assert.equal(completed.headers.get("location"), "/");
  assert(
    completed.headers
      .getSetCookie()
      .some((value) => value.startsWith("wos-session=") && !value.startsWith("wos-session=;")),
    "SDK callback must issue an encrypted session on Cloudflare",
  );
  const html = await Promise.all(
    ["alice", "bob"].map(async (id) => {
      const response = await runtime.dispatchFetch("https://fud.example/", {
        headers: { Cookie: sessions.get(id).cookie },
      });
      assert.equal(response.status, 200);
      const content = await response.text();
      assert(
        content.includes(`SSR FIXTURE ${id.toUpperCase()} CAFE`),
        "Populated record must appear in the server-rendered HTML",
      );
      for (const session of sessions.values()) {
        assert(!content.includes(session.accessToken), "Session token must never enter HTML");
        assert(!content.includes(session.refreshToken), "Refresh token must never enter HTML");
      }
      assert(!content.includes("fixture-upstream-secret"), "Upstream extras must never enter HTML");
      return content;
    }),
  );
  assert(
    !html[0].includes("SSR FIXTURE BOB CAFE") && !html[1].includes("SSR FIXTURE ALICE CAFE"),
    "Concurrent Owners must stay isolated",
  );
  const reads = privateReads;
  await (
    await runtime.dispatchFetch("https://fud.example/demo", {
      headers: { Cookie: sessions.get("alice").cookie },
    })
  ).text();
  assert.equal(privateReads, reads, "Demo must bypass private reads even with a session cookie");
  denied = true;
  const rejected = await runtime.dispatchFetch("https://fud.example/", {
    headers: { Cookie: sessions.get("alice").cookie },
  });
  const rejectedHtml = await rejected.text();
  assert(
    !rejectedHtml.includes("SSR FIXTURE ALICE CAFE"),
    "An API auth failure must discard private SSR records",
  );
  const expiredCookie = await cookie("alice", -3600);
  const logout = await runtime.dispatchFetch("https://fud.example/sign-out", {
    redirect: "manual",
    headers: { Cookie: expiredCookie },
  });
  assert.equal(logout.status, 303);
  assert(
    logout.headers
      .getSetCookie()
      .some((value) => value.startsWith("wos-session=;") && /Max-Age=0/.test(value)),
    "Sign-out must expire the SDK session cookie",
  );
  assert(
    !logout.headers
      .getSetCookie()
      .some((value) => value.startsWith("wos-session=") && !value.startsWith("wos-session=;")),
    "AuthKit refresh must not recreate the signed-out session",
  );
  codeOwner = "bob";
  const nextSignIn = await runtime.dispatchFetch("https://fud.example/sign-in", {
    redirect: "manual",
    headers: { Cookie: expiredCookie },
  });
  const nextCallback = new URL("https://fud.example/callback");
  nextCallback.searchParams.set("code", "fixture-bob-code");
  nextCallback.searchParams.set(
    "state",
    new URL(nextSignIn.headers.get("location")).searchParams.get("state"),
  );
  const beforeCallback = authentications;
  const switched = await runtime.dispatchFetch(nextCallback, {
    redirect: "manual",
    headers: {
      Cookie: [
        expiredCookie,
        ...nextSignIn.headers.getSetCookie().map((value) => value.split(";")[0]),
      ].join("; "),
    },
  });
  assert.equal(switched.status, 303);
  const switchedCookies = switched.headers
    .getSetCookie()
    .filter((value) => value.startsWith("wos-session=") && !value.startsWith("wos-session=;"));
  assert.equal(
    switchedCookies.length,
    1,
    "A callback must issue exactly the newly signed-in session",
  );
  const sessionValue = switchedCookies[0].split(";")[0].slice("wos-session=".length);
  const switchedSession = await sessionEncryption.unsealData(decodeURIComponent(sessionValue), {
    password,
    ttl: 0,
  });
  assert.equal(
    switchedSession.user.id,
    "bob",
    "A previous Owner cannot overwrite the callback's new session",
  );
  assert.equal(authentications, beforeCallback + 1, "A callback must exchange only its new code");
  const { rawConfig } = experimental_readRawConfig({ config: "wrangler.web.jsonc" });
  assert(rawConfig.previews, "Declare Preview configuration separately from production");
  assert.equal(rawConfig.env?.preview?.vars, undefined, "The public Preview host has no variables");
  const preview = new Miniflare({
    modules: [{ type: "ESModule", path: resolve(output, "_worker.js") }],
    compatibilityDate: rawConfig.compatibility_date,
    compatibilityFlags: rawConfig.compatibility_flags,
    bindings: rawConfig.previews.vars ?? {},
    serviceBindings: { ASSETS: () => new Response(null, { status: 404 }) },
    fetchMock: remote,
  });
  try {
    const beforePreview = privateReads;
    const headers = { Cookie: sessions.get("bob").cookie };
    const record = await preview.dispatchFetch("https://preview.example/", { headers });
    assert.equal(record.status, 200);
    const html = await record.text();
    assert(
      !html.includes("SSR FIXTURE BOB CAFE"),
      "A production cookie cannot seed Preview records",
    );
    const demo = await preview.dispatchFetch("https://preview.example/demo", { headers });
    assert.equal(demo.status, 200);
    assert((await demo.text()).includes("Maple Market"), "Preview renders the fictional demo");
    const write = await preview.dispatchFetch("https://preview.example/api/fud/payee-group", {
      method: "POST",
      headers: {
        ...headers,
        Origin: "https://preview.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ counterparty: "FIXTURE", group: "food" }),
    });
    assert.equal(write.status, 401, "Preview cannot authenticate a production write");
    assert.equal(privateReads, beforePreview, "Preview makes no private API reads");
  } finally {
    await preview.dispose();
  }
  console.log(
    "Cloudflare platform check passed. SSR, Owner and token isolation, PKCE, account switching, sign-out and demo-only Preview isolation passed.",
  );
} finally {
  await runtime.dispose();
  await remote.close();
}
