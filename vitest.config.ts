import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { svelte } from "@sveltejs/vite-plugin-svelte";

export default defineConfig({
  plugins: [svelte({ configFile: false })],
  ssr: { noExternal: [/^@ruckc\//] },
  resolve: {
    conditions: ["browser"],
    alias: {
      "$app/state": fileURLToPath(new URL("./tests/fixtures/kit-state.ts", import.meta.url)),
      "$app/paths": fileURLToPath(new URL("./tests/fixtures/kit-paths.ts", import.meta.url)),
      "$app/navigation": fileURLToPath(
        new URL("./tests/fixtures/kit-navigation.ts", import.meta.url),
      ),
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
