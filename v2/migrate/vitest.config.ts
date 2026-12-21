import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The migration runs V1's own code, so these tests need the root install as well as v2's.
export default defineConfig({
  test: {
    root: fileURLToPath(new URL("..", import.meta.url)),
    environment: "node",
    include: ["migrate/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
