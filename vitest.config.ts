import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "$app/env/private": fileURLToPath(
        new URL("./tests/fixtures/private-env.ts", import.meta.url),
      ),
      $lib: fileURLToPath(new URL("./src/lib", import.meta.url)),
    },
  },
  test: {
    environment: "edge-runtime",
    include: ["tests/**/*.test.ts"],
  },
});
