import { authkitProxy } from "@workos-inc/authkit-nextjs";

export default authkitProxy({ eagerAuth: true });

// The root layout reads the session, so every page needs the proxy, the 404 page included.
export const config = {
  matcher: [
    "/((?!_next/static|_next/image|icon.svg|apple-icon.png|icons/|manifest.webmanifest|sw.js|favicon.ico).*)",
  ],
};
