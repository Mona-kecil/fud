import { Effect, Schema } from "effect"
import { HttpServerRequest } from "effect/http"
import { ownerHeader, Unauthorized } from "./model.ts"

const OwnerSchema = Schema.Struct({ id: Schema.String }).pipe(Schema.brand("Owner"))
export type Owner = typeof OwnerSchema.Type

export const trustOwnerId = (id: string | undefined): Owner | undefined =>
  id === undefined || id === "" ? undefined : OwnerSchema.make({ id })

export const systemOwner = (id: string): Owner => OwnerSchema.make({ id })

export const trustOwnerHeader: Effect.Effect<Owner, Unauthorized, HttpServerRequest.HttpServerRequest> = Effect.gen(
  function*() {
    const request = yield* HttpServerRequest.HttpServerRequest
    const owner = trustOwnerId(request.headers[ownerHeader] ?? request.cookies["owner"])
    if (owner === undefined) {
      return yield* new Unauthorized({ message: `${ownerHeader} header or owner cookie missing` })
    }
    return owner
  }
)
