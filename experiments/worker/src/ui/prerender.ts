import { Effect } from "effect"
import { HtmlServer } from "effect/ui/html"
import { mkdirSync, writeFileSync } from "node:fs"
import { Shell } from "./Shell.ts"

const rendered = await Effect.runPromise(HtmlServer.renderToHtml(Shell, {}, { budget: 0 }))

const html = `<!doctype html>
<html ${rendered.htmlAttributes}>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="/favicon.svg">${rendered.head}</head>
<body ${rendered.bodyAttributes}>
<div id="app">${rendered.html}</div>
<script type="module" src="/client.js"></script>
</body>
</html>
`
mkdirSync("public", { recursive: true })
writeFileSync("public/index.html", html)
console.log(`shell index.html ${html.length} bytes`)
