import * as env from "$app/env/private";
import { authKitHandle, configureAuthKit } from "@workos/authkit-sveltekit";
import {
  AuthService,
  CookieSessionStorage,
  configure,
  getWorkOS,
  getPKCECookieNameForState,
  sessionEncryption,
  type AuthKitConfig,
  type HeadersBag,
} from "@workos/authkit-session";
import type { RequestEvent } from "@sveltejs/kit";
import type { Handle } from "@sveltejs/kit/hooks";
import { requestApi } from "./api";
import { privateHeaders } from "./headers";

let sessionHandle: Handle | undefined;

function configuration(origin: string): AuthKitConfig {
  return {
    clientId: env.WORKOS_CLIENT_ID ?? "",
    apiKey: env.WORKOS_API_KEY ?? "",
    cookiePassword: env.WORKOS_COOKIE_PASSWORD ?? "",
    redirectUri: `${origin}/callback`,
    cookieName: "wos-session",
    cookieMaxAge: 400 * 86400,
    apiHttps: true,
  };
}

export function authHandle(): Handle {
  if (sessionHandle) return sessionHandle;
  if (!env.WORKOS_REDIRECT_URI) throw new Error("Authentication unavailable.");
  const config = configuration(new URL(env.WORKOS_REDIRECT_URI).origin);
  configureAuthKit(config);
  configure(config);
  const handle: Handle = authKitHandle({ debug: false });
  sessionHandle = handle;
  return handle;
}

class Storage extends CookieSessionStorage<Request, Response> {
  constructor(
    config: AuthKitConfig,
    private readonly event: RequestEvent,
  ) {
    super(config);
  }
  async getCookie(_request: Request, name: string) {
    return this.event.cookies.get(name) ?? null;
  }
  protected async applyHeaders(response: Response | undefined, headers: HeadersBag) {
    if (!response) return;
    appendHeaders(response.headers, headers);
    return { response };
  }
}

function service(event: RequestEvent) {
  const config = configuration(event.url.origin);
  return new AuthService(config, new Storage(config, event), getWorkOS(), sessionEncryption);
}

function appendHeaders(target: Headers, bag: HeadersBag | undefined) {
  for (const [name, value] of Object.entries(bag ?? {}))
    for (const item of Array.isArray(value) ? value : [value]) target.append(name, item);
}

export async function signIn(event: RequestEvent) {
  const response = new Response(null, { status: 302, headers: privateHeaders });
  try {
    const result = await service(event).createSignIn(response, { returnPathname: "/" });
    appendHeaders(response.headers, result.headers);
    response.headers.set("Location", result.url);
    return response;
  } catch {
    return new Response(null, {
      status: 303,
      headers: { ...privateHeaders, Location: "/?auth=unavailable" },
    });
  }
}

function reentry(event: Pick<RequestEvent, "url" | "cookies">) {
  const state = event.url.searchParams.get("state");
  const hasVerifier = state && event.cookies.get(getPKCECookieNameForState(state)) === state;
  if (
    !state ||
    !event.url.searchParams.has("code") ||
    hasVerifier ||
    event.url.searchParams.has("resume")
  )
    return null;
  // A first-party page restores cookies omitted by a Home Screen OAuth return.
  const nonce = crypto.randomUUID();
  return new Response(
    `<!doctype html><html lang="id"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Masuk ke Fud</title><p>Melanjutkan login…</p><script nonce="${nonce}">const next = new URL(location.href); next.searchParams.set("resume", "1"); location.replace(next.href);</script><noscript><a href="/sign-in">Coba masuk lagi</a></noscript></html>`,
    {
      headers: {
        ...privateHeaders,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
      },
    },
  );
}

async function announceSignIn(accessToken: string) {
  try {
    await requestApi("event", {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "signed_in" }),
      cache: "no-store",
      redirect: "manual",
    });
  } catch {
    // A lost event never blocks a sign-in.
  }
}

export async function callback(event: RequestEvent) {
  const resume = reentry(event);
  if (resume) return resume;
  const sdk = service(event);
  const response = new Response(null, {
    status: 303,
    headers: { ...privateHeaders, Location: "/?auth=failed" },
  });
  const state = event.url.searchParams.get("state") ?? undefined;
  const code = event.url.searchParams.get("code");
  try {
    if (!code || event.url.searchParams.has("error")) throw new Error("Authentication failed.");
    // The SDK's framework callback logs raw provider errors. Its session service does not.
    const result = await sdk.handleCallback(event.request, response, { code, state });
    appendHeaders(response.headers, result.headers);
    response.headers.set("Location", result.returnPathname);
    // The API Worker owns the opt-out and the PostHog keys, so it receives the event.
    const sent = announceSignIn(result.authResponse.accessToken);
    if (event.platform?.ctx) event.platform.ctx.waitUntil(sent);
    else await sent;
  } catch {
    if (state) {
      try {
        const cleared = await sdk.clearPendingVerifier(response, { state });
        appendHeaders(response.headers, cleared.headers);
      } catch {}
    }
  }
  return response;
}

export async function endSession(event: RequestEvent) {
  const sdk = service(event);
  if (!event.locals.auth.sessionId) {
    const response = new Response(null, {
      status: 303,
      headers: { ...privateHeaders, Location: "/" },
    });
    const cleared = await sdk.clearSession(response);
    appendHeaders(response.headers, cleared.headers);
    return response;
  }
  const result = await sdk.signOut(event.locals.auth.sessionId, { returnTo: event.url.origin });
  const response = new Response(null, {
    status: 303,
    headers: { ...privateHeaders, Location: result.logoutUrl },
  });
  appendHeaders(response.headers, result.headers);
  return response;
}
