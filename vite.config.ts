import { sveltekit } from "@sveltejs/kit/vite";
import adapter from "@sveltejs/adapter-cloudflare";
import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [
    sveltekit({
      adapter: adapter({
        config: "wrangler.web.jsonc",
        platformProxy: { envFiles: [".env.local"] },
      }),
    }),
  ],
  resolve: { alias: { $lib: fileURLToPath(new URL("./src/lib", import.meta.url)) } },
  server: { port: 3100, strictPort: true },
  preview: { port: 3100, strictPort: true },
});
