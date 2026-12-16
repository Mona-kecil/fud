import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vitest/config";
import { fileURLToPath } from "node:url";
import { svelte } from "@sveltejs/vite-plugin-svelte";

// Mirrors Wrangler's module rules: Data yields an ArrayBuffer, CompiledWasm a WebAssembly.Module.
function workerAssets(): Plugin {
  const suffix = "?worker-asset";
  return {
    name: "worker-assets",
    enforce: "pre",
    // The query keeps Vite from externalizing wasm that lives in node_modules.
    async resolveId(source, importer, options) {
      if (!/\.(ttf|wasm)$/.test(source)) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return resolved ? resolved.id + suffix : null;
    },
    load(id) {
      if (!id.endsWith(suffix)) return null;
      const path = id.slice(0, -suffix.length);
      const base64 = readFileSync(path).toString("base64");
      if (path.endsWith(".wasm"))
        return `export default new WebAssembly.Module(Buffer.from("${base64}", "base64"));`;
      return `const b = Buffer.from("${base64}", "base64"); export default b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);`;
    },
  };
}

export default defineConfig({
  plugins: [workerAssets(), svelte({ configFile: false })],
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
    server: { deps: { inline: [/\.wasm/] } },
    environment: "edge-runtime",
    include: ["tests/**/*.test.ts"],
  },
});
