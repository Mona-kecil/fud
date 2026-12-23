import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["**/*.test.ts"],
    exclude: ["node_modules/**", "migrate/**"],
    // A property test on a busy machine passes the default five seconds and says nothing by it.
    testTimeout: 30_000,
  },
});
