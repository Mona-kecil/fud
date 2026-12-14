import { build, transform } from "esbuild";
import { compile, compileModule } from "svelte/compiler";
import { readFile, mkdtemp, mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { render } from "svelte/server";
import type { Component } from "svelte";

export async function renderSvelte(filename: string, props: Record<string, unknown> = {}) {
  await mkdir("node_modules/.cache", { recursive: true });
  const directory = await mkdtemp("node_modules/.cache/fud-ssr-");
  const output = resolve(directory, "component.mjs");
  try {
    await build({
      stdin: {
        contents: `export { default } from ${JSON.stringify(resolve(filename))}; export { render } from "svelte/server";`,
        resolveDir: process.cwd(),
        loader: "js",
      },
      outdir: directory,
      entryNames: "component",
      outExtension: { ".js": ".mjs" },
      splitting: true,
      bundle: true,
      loader: { ".webp": "file" },
      platform: "node",
      format: "esm",
      packages: "external",
      logLevel: "silent",
      plugins: [
        {
          name: "svelte-server-test",
          setup(builder) {
            builder.onResolve({ filter: /^\$app\// }, (args) => ({
              path: args.path,
              namespace: "kit-test",
            }));
            builder.onLoad({ filter: /.*/, namespace: "kit-test" }, (args) => ({
              contents:
                args.path === "$app/state"
                  ? `export const page = { url: new URL(${JSON.stringify(window.location.href)}), state: {} };`
                  : args.path === "$app/paths"
                    ? 'export const resolve = (path) => path.replace(/\\/\\[\\[[^\\]]+\\]\\]/g, "");'
                    : 'export function goto() { throw new Error("Navigation cannot run during SSR"); }',
              loader: "js",
            }));
            builder.onLoad({ filter: /\.module\.css$/ }, () => ({
              contents: "export default new Proxy({}, { get: (_, key) => key });",
              loader: "js",
            }));
            builder.onLoad({ filter: /\.svelte$/ }, async (args) => ({
              contents: compile(await readFile(args.path, "utf8"), {
                filename: args.path,
                generate: "server",
              }).js.code,
              loader: "js",
            }));
            builder.onLoad({ filter: /\.svelte\.ts$/ }, async (args) => {
              const source = await transform(await readFile(args.path, "utf8"), { loader: "ts" });
              return {
                contents: compileModule(source.code, { filename: args.path, generate: "server" }).js
                  .code,
                loader: "js",
              };
            });
          },
        },
      ],
    });
    const compiled: { default: Component<Record<string, unknown>>; render: typeof render } =
      await import(/* @vite-ignore */ pathToFileURL(output).href);
    return compiled.render(compiled.default, { props }).body.replace(/<!--[\s\S]*?-->/g, "");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
