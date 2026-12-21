import { defineConfig, globalIgnores } from "eslint/config";
import ts from "typescript-eslint";
import svelte from "eslint-plugin-svelte";

export default defineConfig([
  ...ts.configs.recommended,
  ...svelte.configs.recommended,
  {
    files: ["**/*.svelte", "**/*.svelte.ts"],
    languageOptions: { parserOptions: { parser: ts.parser } },
  },
  {
    rules: {
      "svelte/prefer-svelte-reactivity": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { varsIgnorePattern: "^_", argsIgnorePattern: "^_" },
      ],
    },
  },
  globalIgnores([
    ".svelte-kit/**",
    ".next/**",
    ".convex/**",
    ".wrangler/**",
    ".agents/**",
    ".claude/**",
    ".design-system/**",
    ".verify/**",
    "v2/**",
    "experiments/**",
    "next-env.d.ts",
  ]),
]);
