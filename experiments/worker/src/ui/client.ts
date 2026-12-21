import { Context, Effect, Layer } from "effect"
import { HttpClient } from "effect/http"
import { HttpApiClient } from "effect/http-api"
import { UiHttpApi } from "effect/ui"
import { Api } from "../api.ts"
import { ownerHeader } from "../model.ts"

export class OwnerHint extends Context.Service<OwnerHint, string>()("fud/OwnerHint") {}

const signIn = () => globalThis.location.assign("/signin")

const abandonRequestForSignIn = Effect.sync(signIn).pipe(Effect.andThen(Effect.never))

export class ApiClient extends Context.Service<ApiClient, HttpApiClient.ForApi<typeof Api>>()("fud/ApiClient") {
  static readonly layer = Layer.effect(
    ApiClient,
    Effect.gen(function*() {
      const hint = yield* OwnerHint
      return yield* HttpApiClient.make(Api, {
        baseUrl: globalThis.location.origin,
        transformClient: HttpClient.tap((response) => {
          if (response.status === 401) return Effect.sync(signIn)
          const verified = response.headers[ownerHeader]
          if (verified !== undefined && verified !== hint) return abandonRequestForSignIn
          return Effect.void
        })
      })
    })
  )
}

export class GetSummary extends UiHttpApi.QueryService<GetSummary>()("payments/GetSummary", {
  api: Api,
  client: ApiClient,
  group: "payments",
  endpoint: "summary",
  staleTime: 0,
  persist: true
}) {}

export class RecordPayment extends UiHttpApi.CommandService<RecordPayment>()("payments/RecordPayment", {
  api: Api,
  client: ApiClient,
  group: "payments",
  endpoint: "record",
  invalidates: () => [GetSummary]
}) {}

export const HttpData = Layer.mergeAll(GetSummary.layer, RecordPayment.layer)
