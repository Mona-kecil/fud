import { Effect, Layer } from "effect"
import { HttpServerResponse } from "effect/http"
import { HttpApiBuilder, HttpApiMiddleware } from "effect/http-api"
import { Api, OwnerMiddleware, SchemaErrors } from "./api.ts"
import { type Owner, trustOwnerHeader } from "./door.ts"
import { InvalidInput, ownerHeader } from "./model.ts"
import { CurrentOwner, Store } from "./services.ts"

const announceOwner = (response: HttpServerResponse.HttpServerResponse, owner: Owner) =>
  HttpServerResponse.setHeader(response, ownerHeader, owner.id)

export const OwnerMiddlewareLive = Layer.succeed(
  OwnerMiddleware,
  (httpEffect) =>
    Effect.flatMap(trustOwnerHeader, (owner) =>
      Effect.provideService(httpEffect, CurrentOwner, owner).pipe(
        Effect.map((response) => announceOwner(response, owner))
      ))
)

export const SchemaErrorsLive = HttpApiMiddleware.layerSchemaErrorTransform(
  SchemaErrors,
  (error) => Effect.fail(new InvalidInput({ kind: error.kind, issues: String(error.cause) }))
)

export const PaymentsHandlers = HttpApiBuilder.group(
  Api,
  "payments",
  Effect.fn(function*(handlers) {
    const store = yield* Store
    return handlers.handleAll({
      summary: () => store.summary().pipe(Effect.orDie),
      record: ({ payload }) => store.record(payload).pipe(Effect.catchTag("StoreError", Effect.die))
    })
  })
)

export const ApiRoutes = HttpApiBuilder.layer(Api).pipe(
  Layer.provide(PaymentsHandlers),
  Layer.provide(OwnerMiddlewareLive),
  Layer.provide(SchemaErrorsLive)
)
