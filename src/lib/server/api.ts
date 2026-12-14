import * as env from "$app/env/private";
import { stagingOrigin } from "../../../domain/staging";

export function requestApi(path: string, init: RequestInit) {
  if (env.WORKOS_REDIRECT_URI === stagingOrigin + "/callback") {
    // Staging must never fall back to a public or production API URL.
    if (!env.FUD_STAGING_API) throw new Error("Staging API unavailable.");
    return env.FUD_STAGING_API.fetch(new URL("/" + path, stagingOrigin), init);
  }
  if (!env.FUD_API_URL) throw new Error("API unavailable.");
  return fetch(new URL("/" + path, env.FUD_API_URL), init);
}
