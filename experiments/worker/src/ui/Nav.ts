import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { AppRoute } from "./routes.ts"

export const Nav = Html.component({
  name: "Nav",
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    h.nav(
      h.a.attr("href", AppRoute.Home.href()).children("Home"),
      h.a.attr("href", AppRoute.Month.href()).children("Month")
    )
})
