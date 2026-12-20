import type { AuthKitAuth } from "@workos/authkit-sveltekit";
import type { Cookies, RequestEvent } from "@sveltejs/kit";

export class CookieStore {
  private values = new Map<string, string>();
  constructor(readonly headers = new Headers()) {}
  get(name: string) {
    const value = this.values.get(name);
    return value === undefined ? undefined : { value };
  }
  set(name: string, value: string, options: NonNullable<Parameters<Cookies["set"]>[2]> = {}) {
    this.values.set(name, value);
    this.headers.append(
      "Set-Cookie",
      `${name}=${encodeURIComponent(value)}; Path=${options.path}; Max-Age=${options.maxAge ?? 0}${options.secure ? "; Secure" : ""}${options.httpOnly ? "; HttpOnly" : ""}; SameSite=${options.sameSite}`,
    );
  }
  all() {
    return [...this.values].map(([name, value]) => ({ name, value }));
  }
}

export function event(
  request: Request,
  options: { auth?: AuthKitAuth; path?: string; cookies?: CookieStore } = {},
) {
  const store = options.cookies ?? new CookieStore();
  const headers = new Headers();
  return {
    request,
    url: new URL(request.url),
    params: { path: options.path },
    locals: { auth: options.auth ?? { user: null } },
    cookies: {
      get: (name: string) => store.get(name)?.value,
      getAll: () => store.all(),
      set: store.set.bind(store),
      delete: (name: string, settings: Parameters<Cookies["delete"]>[1]) =>
        store.set(name, "", { ...settings, maxAge: 0 }),
      serialize: () => "",
      parse: () => ({ name: "fixture", value: "fixture" }),
    },
    setHeaders: (values: Record<string, string>) => {
      for (const [name, value] of Object.entries(values)) headers.set(name, value);
    },
    fetch: globalThis.fetch,
    getClientAddress: () => "127.0.0.1",
    platform: undefined,
    route: { id: null },
    isDataRequest: false,
    isSubRequest: false,
    isRemoteRequest: false,
    // Kit types the spans from @opentelemetry/api once the Sentry SDK installs it.
    tracing: { enabled: false, root: undefined as never, current: undefined as never },
  } satisfies RequestEvent;
}

export function owner(id = "fixture-owner"): AuthKitAuth {
  return {
    user: {
      id,
      object: "user",
      email: `${id}@example.test`,
      emailVerified: true,
      profilePictureUrl: null,
      firstName: null,
      lastName: null,
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
      lastSignInAt: null,
      externalId: null,
      metadata: {},
      locale: null,
    },
    accessToken: `fixture-session-${id}`,
    sessionId: `fixture-sid-${id}`,
  };
}
