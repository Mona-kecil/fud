import type { Handle, HandleServerError } from "@sveltejs/kit/hooks";
import { authHandle } from "$lib/server/auth";
import { privateHeaders } from "$lib/server/headers";

export function isPublicPath(path: string) {
  return (
    path === "/demo" ||
    path.startsWith("/demo/") ||
    path.startsWith("/_app/") ||
    /^\/(?:icon\.png|apple-icon\.png|mascot-(?:hug|sorting|welcome)-v1\.png|mascot\.png|logo\.png|manifest\.webmanifest|sw\.js|favicon\.ico)$/.test(
      path,
    ) ||
    /^\/icons\/icon-(?:192|512)\.png$/.test(path)
  );
}

export const handle: Handle = async ({ event, resolve }) => {
  event.locals.auth = { user: null };
  if (isPublicPath(event.url.pathname)) {
    const response = await resolve(event);
    if (event.url.pathname === "/sw.js") response.headers.set("Cache-Control", "no-cache");
    return response;
  }
  let authenticate: Handle;
  try {
    authenticate = authHandle();
  } catch {
    const response = await resolve(event);
    for (const [name, value] of Object.entries(privateHeaders)) response.headers.set(name, value);
    return response;
  }
  const response =
    event.url.pathname === "/sign-in" || event.url.pathname === "/callback"
      ? await resolve(event)
      : await authenticate({ event, resolve });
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

export const handleError: HandleServerError = () => ({
  message: "Request could not be completed.",
});
