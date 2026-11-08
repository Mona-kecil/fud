import { defineConfig } from "vitest/config";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [svelte({ configFile: false })],
  resolve: {
    conditions: ["browser"],
    alias: {
      "$app/state": fileURLToPath(new URL("./fixtures/kit-state.ts", import.meta.url)),
      "$app/navigation": fileURLToPath(new URL("./fixtures/kit-navigation.ts", import.meta.url)),
    },
  },
  test: {
    environment: "happy-dom",
    include: ["tests/controller-state.test.ts", "tests/nota.test.ts", "tests/dashboard.test.ts"],
  },
});
