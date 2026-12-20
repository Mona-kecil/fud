import { requestApi } from "./api";
import type { RequestEvent } from "@sveltejs/kit";
import { endSession } from "./auth";

export async function signOut(event: RequestEvent) {
  const { user, accessToken } = event.locals.auth;
  const store = event.cookies;
  const endpoint = store.get("__Host-fud-push-endpoint");
  if (endpoint && store.get("__Host-fud-push-owner") === user?.id) {
    const failure = () =>
      new Response(
        "Notifikasi perangkat belum dapat dimatikan. Periksa koneksi lalu coba keluar lagi.",
        {
          status: 503,
          headers: {
            "Cache-Control": "private, no-store",
            "Content-Type": "text/plain; charset=utf-8",
          },
        },
      );
    if (!accessToken) return failure();
    try {
      const response = await requestApi("push/unsubscribe?release=1", {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint }),
        cache: "no-store",
        redirect: "manual",
      });
      if (!response.ok) return failure();
    } catch {
      return failure();
    }
  }
  for (const name of ["__Host-fud-push-owner", "__Host-fud-push-endpoint"]) {
    store.set(name, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  }
  return endSession(event);
}
