import { handleAuth } from "@workos-inc/authkit-nextjs";
import type { NextRequest } from "next/server";

const complete = handleAuth({ returnPathname: "/" });

export async function GET(request: NextRequest) {
  const state = request.nextUrl.searchParams.get("state");
  const hasVerifier = request.cookies
    .getAll()
    .some(({ name, value }) => name.startsWith("wos-auth-verifier") && value === state);
  if (
    state &&
    request.nextUrl.searchParams.has("code") &&
    !hasVerifier &&
    !request.nextUrl.searchParams.has("resume")
  ) {
    // Commit a first-party page before retrying a return that omitted its verifier cookie.
    const nonce = crypto.randomUUID();
    return new Response(
      `<!doctype html><html lang="id"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Masuk ke Fud</title><p>Melanjutkan login…</p><script nonce="${nonce}">const next = new URL(location.href); next.searchParams.set("resume", "1"); location.replace(next.href);</script><noscript><a href="/sign-in">Coba masuk lagi</a></noscript></html>`,
      {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "private, no-store",
          "Referrer-Policy": "no-referrer",
          "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  }
  return complete(request);
}
