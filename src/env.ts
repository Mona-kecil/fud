import { defineEnvVars } from "@sveltejs/kit/env";

const optional = { schema: (value: string | undefined) => value };

export const variables = defineEnvVars({
  FUD_API_URL: optional,
  WORKOS_CLIENT_ID: optional,
  WORKOS_API_KEY: optional,
  WORKOS_COOKIE_PASSWORD: optional,
  WORKOS_REDIRECT_URI: optional,
});
