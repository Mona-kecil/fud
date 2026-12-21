import { Schema } from "effect"
import { Head } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { Nav } from "./Nav.ts"

export const Shell = Html.component({
  name: "Shell",
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title("fud"), HtmlHead.lang("id")],
  view: (h) => h.div(Nav(h, { key: "nav" }), h.main(h.p("Loading")))
})
