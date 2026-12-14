// @vitest-environment node
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { expect, test, vi } from "vitest";
import { stagingOrigin } from "../domain/staging";
import { requireOwner } from "../worker/auth";
import type { Env } from "../worker/env";

test("the staging API rejects other valid users, foreign tokens and a missing allowlist", async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "stage", alg: "RS256", use: "sig" };
  const env = {
    APP_ORIGIN: stagingOrigin,
    WORKOS_CLIENT_ID: "client_stage",
    WORKOS_ISSUER: "https://issuer.example",
    FUD_STAGING_OWNER_ID: "allowed",
  } as Env;
  async function request(user: string, client = env.WORKOS_CLIENT_ID) {
    const jwt = await new SignJWT({ client_id: client, sid: "stage-session" })
      .setProtectedHeader({ alg: "RS256", kid: "stage" })
      .setSubject(user)
      .setIssuer(env.WORKOS_ISSUER)
      .setExpirationTime("1m")
      .sign(privateKey);
    return new Request(stagingOrigin + "/gmail", { headers: { Authorization: "Bearer " + jwt } });
  }
  vi.stubGlobal("fetch", async () => Response.json({ keys: [jwk] }));
  try {
    const allowed = await request("allowed");
    await expect(requireOwner(allowed, env)).resolves.toMatchObject({ userId: "allowed" });
    await expect(requireOwner(await request("someone"), env)).rejects.toMatchObject({
      status: 403,
    });
    await expect(requireOwner(await request("allowed", "client_prod"), env)).rejects.toMatchObject({
      status: 401,
    });
    await expect(
      requireOwner(allowed, { ...env, FUD_STAGING_OWNER_ID: undefined }),
    ).rejects.toMatchObject({ status: 403 });
  } finally {
    vi.unstubAllGlobals();
  }
});
