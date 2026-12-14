import { requestApi } from "./api";
import { error, type RequestEvent } from "@sveltejs/kit";
import { z } from "zod";
import { jakartaDate, shownMonth } from "../../../app/month";
import type { Bootstrap, Loaded } from "../bootstrap";
import { privateHeaders } from "./headers";
import { recordPathFor } from "../../../app/recordPath";
import { homeSchema, gmailSchema, payeeSchema, recordSchema } from "./record";

type BootstrapEvent = Pick<RequestEvent, "url" | "locals" | "cookies" | "setHeaders">;

export async function read<T>(
  path: string,
  token: string,
  schema: z.ZodType<T>,
): Promise<Loaded<T>> {
  let response: Response;
  try {
    response = await requestApi(path, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
      redirect: "manual",
    });
  } catch {
    return { kind: "unavailable", reason: "transport" };
  }
  if (response.status === 401 || response.status === 403)
    return { kind: "unavailable", reason: "auth" };
  if (!response.ok) return { kind: "unavailable", reason: "server" };
  try {
    const input: unknown = await response.json();
    const parsed = schema.safeParse(input);
    return parsed.success
      ? { kind: "ready", data: parsed.data }
      : { kind: "unavailable", reason: "server" };
  } catch {
    return { kind: "unavailable", reason: "server" };
  }
}

export async function loadBootstrap(event: BootstrapEvent): Promise<{ bootstrap: Bootstrap }> {
  event.setHeaders(privateHeaders);
  const { url } = event;
  const now = Date.now();
  const demo = url.pathname === "/demo" || url.pathname.startsWith("/demo/");

  const inputUrl = url.href;
  if (demo && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) error(404);
  if (demo) return { bootstrap: { kind: "demo", now, url: inputUrl } };
  const { user, accessToken } = event.locals.auth;
  if (!user || !accessToken) return { bootstrap: { kind: "signed-out" } };
  const today = jakartaDate(now);
  const month = shownMonth(url.searchParams.get("month"), today.slice(0, 7));
  const recordPath = recordPathFor(url, month, today);
  const name = url.pathname === "/payee" ? url.searchParams.get("name") : null;
  const [record, gmail, payee] = await Promise.all([
    recordPath.startsWith("home?")
      ? read(recordPath, accessToken, homeSchema)
      : read(recordPath, accessToken, recordSchema),
    read("gmail", accessToken, gmailSchema),
    name ? read(`payee?${new URLSearchParams({ name, today })}`, accessToken, payeeSchema) : null,
  ]);
  if (
    [record, gmail, payee].some(
      (result) => result?.kind === "unavailable" && result.reason === "auth",
    )
  )
    return { bootstrap: { kind: "signed-out" } };
  return {
    bootstrap: {
      kind: "owner",
      owner: user.id,
      now,

      url: inputUrl,
      recordPath,
      record,
      gmail: gmail.kind === "ready" ? gmail.data : null,
      payee: name ? { name, data: payee?.kind === "ready" ? payee.data : null } : null,
    },
  };
}
