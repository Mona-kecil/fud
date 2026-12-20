import { setUser } from "@sentry/browser";

// The id is the pseudonymous one the server made. The scrubber drops every other user field.
export function identifyMonitor(id: string | undefined) {
  setUser(id ? { id } : null);
}
