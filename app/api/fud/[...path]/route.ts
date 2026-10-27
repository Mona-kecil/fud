import { withAuth } from "@workos-inc/authkit-nextjs";
import { cookies } from "next/headers";

const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
};

const reads: Record<string, readonly string[]> = {
  dashboard: ["month", "today"],
  payee: ["name", "today"],
  gmail: [],
  ai: [],
};
const writes = new Set([
  "preferences",
  "payee-group",
  "repeating-end",
  "push/subscribe",
  "push/unsubscribe",
  "push/status",
  "gmail/connect",
  "gmail/import",
  "gmail/disconnect",
  "ai/access",
  "ai/undo",
]);

function failure(status: number) {
  return Response.json({ error: "Request could not be completed." }, { status, headers });
}

function callbackResult(connected: boolean) {
  return new Response(null, {
    status: 303,
    headers: { ...headers, Location: `/emails?gmail=${connected ? "connected" : "error"}` },
  });
}

type Context = { params: Promise<{ path: string[] }> };

async function boundedText(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const bytes = new Uint8Array(8192);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > bytes.byteLength) {
        await reader.cancel();
        return null;
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
    return new TextDecoder().decode(bytes.subarray(0, size));
  } finally {
    reader.releaseLock();
  }
}

async function forward(request: Request, context: Context) {
  const path = (await context.params).path.join("/");
  const source = new URL(request.url);
  const callback = request.method === "GET" && path === "gmail/callback";
  const queryKeys = Object.hasOwn(reads, path) ? reads[path] : undefined;
  if (!callback && !(request.method === "GET" ? queryKeys : writes.has(path))) return failure(404);
  if (request.method === "POST" && request.headers.get("Origin") !== source.origin)
    return failure(403);

  try {
    const { user, accessToken } = await withAuth();
    if (!user || !accessToken) return callback ? callbackResult(false) : failure(401);
    const method = callback ? "POST" : request.method;
    const body = callback
      ? JSON.stringify({
          ...(source.searchParams.has("code") ? { code: source.searchParams.get("code") } : {}),
          state: source.searchParams.get("state") ?? "",
          ...(source.searchParams.has("error") ? { error: source.searchParams.get("error") } : {}),
        })
      : method === "POST"
        ? await boundedText(request)
        : undefined;
    if (body === null) return failure(413);
    let endpoint: string | undefined;
    if (path.startsWith("push/")) {
      const input: unknown = JSON.parse(body ?? "null");
      if (
        typeof input !== "object" ||
        input === null ||
        !("endpoint" in input) ||
        typeof input.endpoint !== "string" ||
        input.endpoint.length === 0 ||
        input.endpoint.length > 4096
      )
        return failure(400);
      endpoint = input.endpoint;
      if (path === "push/status") {
        const store = await cookies();
        return Response.json(
          {
            active:
              store.get("__Host-fud-push-owner")?.value === user.id &&
              store.get("__Host-fud-push-endpoint")?.value === endpoint,
          },
          { headers },
        );
      }
    }
    if (!process.env.FUD_API_URL) return callback ? callbackResult(false) : failure(503);
    const target = new URL(`/${path}`, process.env.FUD_API_URL);
    if (!callback && request.method === "GET") {
      for (const key of queryKeys ?? []) {
        const value = source.searchParams.get(key);
        if (value !== null) target.searchParams.set(key, value);
      }
    }
    const response = await fetch(target, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
      },
      body,
      cache: "no-store",
      redirect: "error",
    });
    if (callback) return callbackResult(response.ok);
    if (!response.ok) return failure(response.status);
    if (endpoint !== undefined) {
      const store = await cookies();
      if (
        path === "push/subscribe" ||
        (store.get("__Host-fud-push-owner")?.value === user.id &&
          store.get("__Host-fud-push-endpoint")?.value === endpoint)
      ) {
        for (const { name, value } of [
          { name: "__Host-fud-push-owner", value: user.id },
          { name: "__Host-fud-push-endpoint", value: endpoint },
        ]) {
          store.set(name, path === "push/subscribe" ? value : "", {
            httpOnly: true,
            secure: true,
            sameSite: "lax",
            path: "/",
            maxAge: path === "push/subscribe" ? 400 * 86400 : 0,
          });
        }
      }
    }
    if (response.status === 204) return new Response(null, { status: 204, headers });
    return Response.json(await response.json(), { status: response.status, headers });
  } catch {
    return callback ? callbackResult(false) : failure(502);
  }
}

export const GET = forward;
export const POST = forward;
export function HEAD() {
  return new Response(null, { status: 405, headers });
}
