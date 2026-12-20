import type { AuthKitAuth } from "@workos/authkit-sveltekit";

declare global {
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
