import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import type { Env } from "./env";
import { HttpError } from "./errors";

export type McpOwner = Readonly<{
  userId: string;
  clientId: string;
  consentId: string;
  scopes?: readonly string[];
}>;

let cached: { origin: string; keys: ReturnType<typeof createRemoteJWKSet> } | undefined;

export async function requireMcpOwner(request: Request, env: Env): Promise<McpOwner> {
  if (!env.WORKOS_AUTHKIT_ORIGIN || !env.MCP_RESOURCE_URL)
    throw new HttpError(503, "AI access is not configured.");
  const token = /^Bearer ([^\s]+)$/.exec(request.headers.get("Authorization") ?? "")?.[1];
  if (!token) throw new HttpError(401, "Connect Fud through your AI client's sign-in flow.");
  if (cached?.origin !== env.WORKOS_AUTHKIT_ORIGIN)
    cached = {
      origin: env.WORKOS_AUTHKIT_ORIGIN,
      keys: createRemoteJWKSet(new URL("/oauth2/jwks", env.WORKOS_AUTHKIT_ORIGIN)),
    };
  try {
    const { payload } = await jwtVerify(token, cached.keys, {
      algorithms: ["RS256"],
      issuer: env.WORKOS_AUTHKIT_ORIGIN,
      audience: env.MCP_RESOURCE_URL,
      requiredClaims: ["exp", "sub", "client_id", "sid"],
    });
    if (
      typeof payload.sub !== "string" ||
      !payload.sub ||
      typeof payload.client_id !== "string" ||
      !payload.client_id ||
      payload.client_id === env.WORKOS_CLIENT_ID ||
      typeof payload.sid !== "string" ||
      !payload.sid
    )
      throw new HttpError(401, "Use a Fud MCP user access token.");
    const scopes =
      typeof payload.scope === "string"
        ? payload.scope
            .split(/\s+/)
            .map((entry) => entry.trim())
            .filter(Boolean)
        : [];
    return { userId: payload.sub, clientId: payload.client_id, consentId: payload.sid, scopes };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof errors.JOSEError)
      throw new HttpError(401, "Reconnect Fud in your AI client.");
    throw new HttpError(503, "AI sign-in could not be checked. Try again.");
  }
}
