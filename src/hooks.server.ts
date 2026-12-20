import * as env from "$app/env/private";
import { stagingOrigin } from "../domain/staging";
import type { Handle, HandleServerError } from "@sveltejs/kit/hooks";
import { authHandle } from "$lib/server/auth";
import { monitored, reportServerError } from "$lib/server/monitor";
import { privateHeaders } from "$lib/server/headers";

const legalPaths = ["/privacy", "/terms"];
// Browser error reports pass through here before sign-in, so it stays outside the auth gate.
const monitoringPath = "/api/monitoring";

export function isPublicPath(path: string) {
  return (
    legalPaths.includes(path) ||
    path === monitoringPath ||
    path.startsWith("/_app/") ||
    /^\/(?:icon\.png|apple-icon\.png|mascot-(?:hug|sorting|welcome)-v1\.png|mascot\.png|logo\.png|manifest\.webmanifest|sw\.js|favicon\.ico)$/.test(
      path,
    ) ||
    /^\/icons\/icon-(?:192|512)\.png$/.test(path)
  );
}

const serve: Handle = async ({ event, resolve }) => {
  event.locals.auth = { user: null };
  if (isPublicPath(event.url.pathname)) {
    const response = await resolve(event);
    if (event.url.pathname === "/sw.js") response.headers.set("Cache-Control", "no-cache");
    if (legalPaths.includes(event.url.pathname))
      for (const [name, value] of Object.entries(privateHeaders)) response.headers.set(name, value);
    return response;
  }
  const staging = event.url.origin === stagingOrigin;
  if (
    staging ||
    env.FUD_STAGING_API ||
    env.FUD_STAGING_OWNER_ID ||
    env.WORKOS_REDIRECT_URI === stagingOrigin + "/callback"
  ) {
    if (
      !staging ||
      !env.FUD_STAGING_API ||
      !env.FUD_STAGING_OWNER_ID ||
      env.WORKOS_REDIRECT_URI !== stagingOrigin + "/callback" ||
      !env.WORKOS_API_KEY ||
      !env.WORKOS_COOKIE_PASSWORD ||
      !env.WORKOS_CLIENT_ID
    ) {
      return new Response("Staging belum siap.", { status: 503, headers: privateHeaders });
    }
  }
  let authenticate: Handle;
  try {
    authenticate = authHandle();
  } catch {
    if (staging) return new Response(null, { status: 503, headers: privateHeaders });
    const response = await resolve(event);
    for (const [name, value] of Object.entries(privateHeaders)) response.headers.set(name, value);
    return response;
  }
  const response =
    event.url.pathname === "/sign-in" || event.url.pathname === "/callback"
      ? await resolve(event)
      : await authenticate({
          event,
          resolve: (request, options) => {
            const { user } = request.locals.auth;
            if (
              staging &&
              user &&
              request.url.pathname !== "/sign-out" &&
              (!user.emailVerified || user.id !== env.FUD_STAGING_OWNER_ID)
            ) {
              return Promise.resolve(
                new Response(
                  '<p>Akun ini tidak memiliki akses staging. <a href="/sign-out">Keluar</a></p>',
                  {
                    status: 403,
                    headers: { ...privateHeaders, "Content-Type": "text/html; charset=utf-8" },
                  },
                ),
              );
            }
            return resolve(request, options);
          },
        });
  if (event.url.pathname === "/sign-out" && response.status >= 300 && response.status < 400) {
    // AuthKit appends refreshed sessions after resolving routes, including sign-out.
    const cookies = response.headers
      .getSetCookie()
      .filter((cookie) => !cookie.startsWith("wos-session=") || cookie.startsWith("wos-session=;"));
    response.headers.delete("Set-Cookie");
    for (const cookie of cookies) response.headers.append("Set-Cookie", cookie);
  }
  for (const [name, value] of Object.entries(privateHeaders)) response.headers.set(name, value);
  return response;
};

export const handle = monitored(serve);

export const handleError: HandleServerError = async (input) => {
  // A framework 404 or a thrown app error is no fault. Only unknown errors are bugs.
  if (input.kind === "unknown") await reportServerError(input.error, input.event);
  return { message: "Request could not be completed." };
};
