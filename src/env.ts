import { defineEnvVars } from "@sveltejs/kit/env";

const optional = { schema: (value: string | undefined) => value };

export const variables = defineEnvVars({
  FUD_API_URL: optional,
  FUD_STAGING_OWNER_ID: optional,
  FUD_STAGING_API: {
    schema: (value: unknown) =>
      value && typeof value === "object" && "fetch" in value && typeof value.fetch === "function"
        ? (value as { fetch: typeof fetch })
        : undefined,
  },
  WORKOS_CLIENT_ID: optional,
  WORKOS_API_KEY: optional,
  WORKOS_COOKIE_PASSWORD: optional,
  WORKOS_REDIRECT_URI: optional,
  SENTRY_DSN: optional,
  PUBLIC_SENTRY_DSN: { ...optional, public: true },
  ANALYTICS_ID_SECRET: optional,
});
