import type { Env } from "./env";

/**
 * Gemini answers 400 to some Cloudflare locations, and cron triggers run wherever capacity is
 * free. Deployed Workers send Gemini requests through fud-gemini, which is placed in Singapore.
 */
export function geminiFetch(
  env: Pick<Env, "GEMINI_EGRESS">,
  url: string,
  init: RequestInit,
): Promise<Response> {
  return env.GEMINI_EGRESS
    ? (env.GEMINI_EGRESS.fetch(url, init as never) as unknown as Promise<Response>)
    : fetch(url, init);
}

/** Google's error status, such as FAILED_PRECONDITION. The message can echo input, so it stays out. */
export async function geminiErrorStatus(response: Response): Promise<string> {
  try {
    const status: unknown = ((await response.json()) as { error?: { status?: unknown } }).error
      ?.status;
    return typeof status === "string" && /^[A-Z_]{1,40}$/.test(status) ? status : "unknown";
  } catch {
    return "unknown";
  }
}
