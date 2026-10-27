import { signOut, withAuth } from "@workos-inc/authkit-nextjs";
import { cookies } from "next/headers";

export async function GET() {
  const { user, accessToken } = await withAuth();
  const store = await cookies();
  const endpoint = store.get("__Host-fud-push-endpoint")?.value;
  if (endpoint && store.get("__Host-fud-push-owner")?.value === user?.id) {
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
    if (!accessToken || !process.env.FUD_API_URL) return failure();
    try {
      const response = await fetch(new URL("/push/unsubscribe", process.env.FUD_API_URL), {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint }),
        cache: "no-store",
        redirect: "error",
      });
      if (!response.ok) return failure();
    } catch {
      return failure();
    }
  }
  for (const name of ["__Host-fud-push-owner", "__Host-fud-push-endpoint"]) {
    store.set(name, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  }
  await signOut();
}
