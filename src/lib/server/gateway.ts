import { requestApi } from "./api";
import type { RequestEvent } from "@sveltejs/kit";
import { z } from "zod";
import { privateHeaders as headers } from "./headers";

const reads: Record<string, readonly string[]> = {
  home: ["today", "revision"],
  history: ["today"],
  dashboard: ["month", "today"],
  payee: ["name", "today"],
  gmail: [],
  ai: [],
  "ai/chats": ["thread", "before"],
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
  "gmail/sync",
  "gmail/receipt-ai",
  "gmail/disconnect",
  "ai/ask",
  "ai/chat",
  "ai/chat-delete",
  "ai/ask-access",
  "ai/suggest",
  "ai/merchants",
  "ai/access",
  "ai/undo",
  "ai/reset-rules",
  "ai/undo-rules",
]);

function failure(status: number) {
  return Response.json({ error: "Request could not be completed." }, { status, headers });
}

function callbackResult(connected: boolean) {
  return new Response(null, {
    status: 303,
    headers: { ...headers, Location: connected ? "/" : "/settings?gmail=error" },
  });
}

type GatewayEvent = Pick<RequestEvent, "request" | "params" | "locals" | "cookies">;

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

export async function forward(event: GatewayEvent) {
  const { request, cookies: store } = event;
  if (request.method !== "GET" && request.method !== "POST") return rejectMethod();
  const path = event.params.path ?? "";
  const source = new URL(request.url);
  const callback = request.method === "GET" && path === "gmail/callback";
  const queryKeys = Object.hasOwn(reads, path) ? reads[path] : undefined;
  if (!callback && !(request.method === "GET" ? queryKeys : writes.has(path))) return failure(404);
  if (request.method === "POST" && request.headers.get("Origin") !== source.origin)
    return failure(403);

  try {
    const { user, accessToken } = event.locals.auth;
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
    if (body === null || (body !== undefined && new TextEncoder().encode(body).byteLength > 8192))
      return callback ? callbackResult(false) : failure(413);
    let endpoint: string | undefined;
    if (path.startsWith("push/")) {
      let input: unknown;
      try {
        input = JSON.parse(body ?? "null");
      } catch {
        return failure(400);
      }
      const parsed = z.object({ endpoint: z.string().min(1).max(4096) }).safeParse(input);
      if (!parsed.success) return failure(400);
      endpoint = parsed.data.endpoint;
      if (path === "push/status") {
        return Response.json(
          {
            active:
              store.get("__Host-fud-push-owner") === user.id &&
              store.get("__Host-fud-push-endpoint") === endpoint,
          },
          { headers },
        );
      }
    }
    const target = new URLSearchParams();
    if (!callback && request.method === "GET") {
      for (const key of queryKeys ?? []) {
        const value = source.searchParams.get(key);
        if (value !== null) target.set(key, value);
      }
    }
    const response = await requestApi(target.size ? path + "?" + target : path, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
      },
      body,
      cache: "no-store",
      redirect: "manual",
    });
    if (callback) return callbackResult(response.ok);
    if (response.status >= 300 && response.status < 400) return failure(502);
    if (!response.ok) return failure(response.status);
    if (path === "ai/chat") {
      if (response.headers.get("Content-Type") !== "application/x-ndjson" || !response.body)
        return failure(502);
      return new Response(response.body, {
        headers: {
          ...headers,
          "Content-Type": "application/x-ndjson",
          "Cache-Control": "private, no-store, no-transform",
        },
      });
    }
    if (endpoint !== undefined) {
      if (
        path === "push/subscribe" ||
        (store.get("__Host-fud-push-owner") === user.id &&
          store.get("__Host-fud-push-endpoint") === endpoint)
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

export function rejectMethod() {
  return new Response(null, { status: 405, headers });
}
