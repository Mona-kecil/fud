import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import { stagingOrigin } from "../domain/staging";
import type { Env } from "./env";
import { HttpError } from "./errors";

export type Owner = Readonly<{ userId: string; sessionId: string }>;

let cachedKeys: { clientId: string; keys: ReturnType<typeof createRemoteJWKSet> } | undefined;

export async function requireOwner(request: Request, env: Env): Promise<Owner> {
  const token = /^Bearer ([^\s]+)$/.exec(request.headers.get("Authorization") ?? "")?.[1];
  if (!token) throw new HttpError(401, "Sign in to open your record.");
  if (!env.WORKOS_CLIENT_ID || !env.WORKOS_ISSUER)
    throw new HttpError(503, "Sign-in is not configured.");
  if (cachedKeys?.clientId !== env.WORKOS_CLIENT_ID) {
    cachedKeys = {
      clientId: env.WORKOS_CLIENT_ID,
      keys: createRemoteJWKSet(
        new URL(`https://api.workos.com/sso/jwks/${encodeURIComponent(env.WORKOS_CLIENT_ID)}`),
      ),
    };
  }
  try {
    const { payload } = await jwtVerify(token, cachedKeys.keys, {
      algorithms: ["RS256"],
      issuer: env.WORKOS_ISSUER,
      requiredClaims: ["exp", "sub", "sid", "client_id"],
    });
    if (
      payload.client_id !== env.WORKOS_CLIENT_ID ||
      typeof payload.sub !== "string" ||
      payload.sub.length === 0 ||
      typeof payload.sid !== "string" ||
      payload.sid.length === 0
    )
      throw new HttpError(401, "Sign in to open your record.");
    if (
      (env.APP_ORIGIN === stagingOrigin || env.FUD_STAGING_OWNER_ID) &&
      env.FUD_STAGING_OWNER_ID !== payload.sub
    )
      throw new HttpError(403, "Staging access denied.");
    return { userId: payload.sub, sessionId: payload.sid };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (
      error instanceof errors.JWTClaimValidationFailed ||
      error instanceof errors.JWTExpired ||
      error instanceof errors.JWSSignatureVerificationFailed ||
      error instanceof errors.JWSInvalid ||
      error instanceof errors.JWTInvalid ||
      error instanceof errors.JOSEAlgNotAllowed ||
      error instanceof errors.JWKSNoMatchingKey
    )
      throw new HttpError(401, "Sign in to open your record.");
    throw new HttpError(503, "Sign-in could not be checked. Try again.");
  }
}
