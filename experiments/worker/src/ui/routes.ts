import { Route } from "effect/ui"

export const AppRoute = Route.union({
  Home: Route.make("/"),
  Month: Route.make("/month"),
  NotFound: Route.make("/*")
})
