// Manual live eval of Tanya Fud against Sumopod. Not part of `pnpm test`.
//   node scripts/eval-ask.mjs [--runs 1] [--cap 0.15] [--concurrency 4] [--only c1,s2]
// Seeds the fictional fixture into a local Miniflare D1, then asks the 40 main and 7 stretch
// questions through the real agent loop. The key comes from .dev.vars and is never printed.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { applyMigrations } from "./local-schema.mjs";

const { values: args } = parseArgs({
  options: {
    runs: { type: "string", default: "1" },
    cap: { type: "string", default: "0.15" },
    concurrency: { type: "string", default: "4" },
    only: { type: "string" },
  },
});
const vars = Object.fromEntries(
  readFileSync(new URL("../.dev.vars", import.meta.url), "utf8")
    .split("\n")
    .map((line) => line.match(/^([A-Z_]+)=(.*)$/))
    .filter(Boolean)
    .map((match) => [match[1], match[2].trim().replace(/^["']|["']$/g, "")]),
);
if (!vars.SUMOPOD_API_KEY || !vars.SUMOPOD_MODEL)
  throw new Error("Set SUMOPOD_API_KEY and SUMOPOD_MODEL in .dev.vars.");

const out = mkdtempSync(join(tmpdir(), "fud-eval-"));
await build({
  entryPoints: [new URL("./eval-ask-run.ts", import.meta.url).pathname],
  outfile: join(out, "run.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["node:*"],
  logLevel: "error",
});
const { run } = await import(pathToFileURL(join(out, "run.mjs")).href);

const runtime = new Miniflare({
  modules: true,
  script: "export default {fetch(){return new Response()}}",
  d1Databases: ["DB"],
});
try {
  const db = await runtime.getD1Database("DB");
  await applyMigrations(db);
  await run({
    db,
    key: vars.SUMOPOD_API_KEY,
    model: vars.SUMOPOD_MODEL,
    runs: Number(args.runs),
    cap: Number(args.cap),
    concurrency: Number(args.concurrency),
    only: args.only ? args.only.split(",") : null,
    log: join(out, "results.jsonl"),
  });
} finally {
  await runtime.dispose();
}
