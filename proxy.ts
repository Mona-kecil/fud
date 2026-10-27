import { authkitProxy } from "@workos-inc/authkit-nextjs";

export default authkitProxy({ eagerAuth: true });

// The fictional demo never reads a session or contacts WorkOS.
export const config = {
  matcher: [
    "/((?!demo(?:/|$)|_next/static|_next/image|icon.svg|apple-icon.png|icons/|manifest.webmanifest|sw.js|favicon.ico).*)",
  ],
};
