import { build } from "esbuild"
import { copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs"

// Empty the folder, not remove it: `wrangler dev` loses its asset watch when the directory goes away.
mkdirSync("public", { recursive: true })
for (const file of readdirSync("public")) rmSync(`public/${file}`, { recursive: true, force: true })

const client = await build({
  entryPoints: ["src/ui/entry-client.ts"],
  outfile: "public/client.js",
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  // The `production` condition drops effect/ui's development checks from the bundle.
  conditions: ["production", "browser"],
  define: { "process.env.NODE_ENV": '"production"' },
  tsconfig: "tsconfig.json",
  metafile: true,
  logLevel: "warning"
})
console.log(`client.js ${Object.values(client.metafile.outputs)[0].bytes} bytes`)

await build({
  entryPoints: ["src/ui/prerender.ts"],
  outfile: ".build/prerender.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node24",
  tsconfig: "tsconfig.json",
  logLevel: "warning"
})
await import("./.build/prerender.mjs")

for (const file of readdirSync("static")) copyFileSync(`static/${file}`, `public/${file}`)
