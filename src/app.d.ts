import type { AuthKitAuth } from "@workos/authkit-sveltekit";

declare global {
  namespace App {
    interface Locals {
      auth: AuthKitAuth;
    }
  }
}

export {};
