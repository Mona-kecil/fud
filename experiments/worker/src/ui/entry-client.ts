import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { KeyValueStore } from "effect/persistence"
import { Router } from "effect/ui"
import { BrowserHost, BrowserRouter } from "effect/ui/html"
import { QueryPersistence } from "effect/ui"
import { App } from "./App.ts"
import { ApiClient, HttpData, OwnerHint } from "./client.ts"
import { AppRoute } from "./routes.ts"

const readOwnerCookie = (): string | null => {
  const raw = /(?:^|; )owner=([^;]*)/.exec(document.cookie)?.[1]
  return raw === undefined || raw === "" ? null : decodeURIComponent(raw)
}

const ownerCookie = readOwnerCookie()
const owner = ownerCookie === null ? "-" : ownerCookie

const Saved = QueryPersistence.layerKvs({ prefix: `fud:${owner}:`, maxAge: "30 days", version: "1" }).pipe(
  Layer.provide(KeyValueStore.layerStorage(() => localStorage))
)

const Data = HttpData.pipe(
  Layer.provide(ApiClient.layer),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(Layer.succeed(OwnerHint, owner))
)

BrowserHost.mount(App, Router.props(AppRoute), document.getElementById("app")!).pipe(
  Layer.provide([BrowserRouter.layer({ routes: AppRoute }), Data, Saved]),
  Layer.launch,
  Effect.runFork
)

if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js")
