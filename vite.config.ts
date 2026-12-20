import { sveltekit } from "@sveltejs/kit/vite";
import adapter from "@sveltejs/adapter-cloudflare";
import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

// Workers Builds sets WORKERS_CI_COMMIT_SHA; Sentry tags each web error with that commit.
const release = process.env.WORKERS_CI_COMMIT_SHA || process.env.GITHUB_SHA;

export default defineConfig({
  define: release ? { "import.meta.env.FUD_RELEASE": JSON.stringify(release) } : {},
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
