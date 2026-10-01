import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { varsIgnorePattern: "^_", argsIgnorePattern: "^_" },
      ],
    },
  },
  {
    files: ["apps-script/Code.js"],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { varsIgnorePattern: "^(installTrigger|syncEmails)$" },
      ],
    },
  },
  globalIgnores([
    ".next/**",
    ".convex/**",
    "convex/_generated/**",
    ".agents/**",
    ".claude/**",
    "next-env.d.ts",
  ]),
]);
