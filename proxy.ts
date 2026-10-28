import { authkitProxy } from "@workos-inc/authkit-nextjs";
import type { NextFetchEvent, NextRequest } from "next/server";

// Sign-in cookies are host-only, so each host must get WorkOS to return to itself.
export default function proxy(request: NextRequest, event: NextFetchEvent) {
  return authkitProxy({ eagerAuth: true, redirectUri: `${request.nextUrl.origin}/callback` })(
    request,
    event,
  );
}

// The fictional demo never reads a session or contacts WorkOS.
export const config = {
  matcher: [
    "/((?!demo(?:/|$)|_next/static|_next/image|icon\\.png$|mascot-(?:hug|sorting|welcome)-v1\\.png$|icon.svg|apple-icon.png|icons/|manifest.webmanifest|sw.js|favicon.ico).*)",
  ],
};
