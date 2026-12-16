import { build } from "esbuild";
import { builtinModules } from "node:module";
process.chdir("/home/monosodiums/github/fud/.claude/worktrees/agent-af5a97da05e3dd99f");
let t = Date.now();
const r = await build({
  plugins: [{ name: "a", setup(b) { b.onResolve({ filter: /\.(wasm|ttf)$/ }, async (a) => { const x = await b.resolve(a.path, { kind: a.kind, resolveDir: a.resolveDir }); console.log("resolved", x.path, x.errors.length); return { path: "./" + x.path.split("/").at(-1), external: true }; }); } }],
  entryPoints: ["worker/index.ts"], bundle: true, write: false, conditions: ["workerd"], platform: "neutral",
  mainFields: ["module", "main"], format: "esm", external: ["node:*", ...builtinModules],
});
console.log("build ms", Date.now() - t, r.outputFiles[0].text.length);
