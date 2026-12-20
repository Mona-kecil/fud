import type { AuthKitAuth } from "@workos/authkit-sveltekit";

declare global {
  interface ImportMetaEnv {
    readonly FUD_RELEASE?: string;
  }
  namespace App {
    interface Locals {
      auth: AuthKitAuth;
    }
    interface Platform {
      ctx?: { waitUntil(promise: Promise<unknown>): void; passThroughOnException(): void };
    }
  }
}

export {};
