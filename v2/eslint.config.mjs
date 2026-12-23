import { defineConfig, globalIgnores } from "eslint/config";
import ts from "typescript-eslint";

const allowImports = (regex, message) => ({
  "no-restricted-imports": ["error", { patterns: [{ regex, message }] }],
});

// Test support for the adapters. It may import test runners and miniflare.
const storeTestFiles = [
  "store/**/*.test.ts",
  "store/**/*.tear.ts",
  "store/contract.ts",
  "store/testing.ts",
  "store/store-model.ts",
  "store/ingest-contract.ts",
  "store/ingest-model.ts",
  "store/mailboxes-contract.ts",
  "store/sync-model.ts",
  "store/sync-world.ts",
  "store/d1/harness.ts",
];

export default defineConfig([
  globalIgnores(["node_modules/**", ".tear-failures/**"]),
  ...ts.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { varsIgnorePattern: "^_", argsIgnorePattern: "^_" },
      ],
    },
  },
  {
    files: ["core/**/*.ts"],
    ignores: ["core/**/*.test.ts"],
    rules: allowImports("^(?!effect(/|$)|\\./)", "core imports only effect and its own files."),
  },
  {
    files: ["core/**/*.test.ts"],
    rules: allowImports("^\\.\\./store(/|$)", "core never imports store."),
  },
  {
    files: ["ingest/**/*.ts"],
    ignores: ["ingest/**/*.test.ts", "ingest/eval/**"],
    rules: allowImports(
      "^(?!effect(/|$)|\\./|\\.\\./core/)",
      "ingest imports effect, core and its own files.",
    ),
  },
  {
    files: ["ingest/**/*.test.ts", "ingest/eval/**/*.ts"],
    rules: allowImports("^(\\.\\./)+(store|migrate)(/|$)", "ingest never imports store or migrate."),
  },
  // The one place that picks an adapter. No test support reaches it.
  {
    files: ["worker.ts"],
    rules: allowImports(
      "^(?!effect(/|$)|@cloudflare/workers-types$|\\./(core|ingest)/|\\./store/d1/(adapter|mailboxes|rates)\\.ts$)",
      "worker.ts imports effect, core, ingest and the D1 adapters.",
    ),
  },
  {
    files: ["store/*.ts"],
    ignores: storeTestFiles,
    rules: allowImports(
      "^(?!effect(/|$)|\\./|\\.\\./core/)",
      "store imports effect, core and its own files.",
    ),
  },
  {
    files: ["store/*/**/*.ts"],
    ignores: storeTestFiles,
    rules: allowImports(
      "^(?!effect(/|$)|@cloudflare/workers-types$|\\./|\\.\\./(?!\\.\\.)|\\.\\./\\.\\./core/)",
      "store imports effect, core and its own files.",
    ),
  },
]);
