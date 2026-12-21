import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware } from "effect/http-api"
import { AmountOutOfRange, InvalidInput, NewPayment, Payment, Summary, Unauthorized } from "./model.ts"
import { CurrentOwner } from "./services.ts"

export class OwnerMiddleware extends HttpApiMiddleware.Service<OwnerMiddleware, {
  provides: CurrentOwner
}>()("fud/OwnerMiddleware", { error: Unauthorized }) {}

export class SchemaErrors extends HttpApiMiddleware.Service<SchemaErrors>()("fud/SchemaErrors", {
  error: InvalidInput
}) {}

export class PaymentsGroup extends HttpApiGroup.make("payments")
  .add(
    HttpApiEndpoint.get("summary", "/summary", { success: Summary }),
    HttpApiEndpoint.post("record", "/payments", {
      payload: NewPayment,
      success: Payment,
      error: AmountOutOfRange
    })
  )
  .middleware(OwnerMiddleware)
  .middleware(SchemaErrors)
  .prefix("/api")
{}

export class Api extends HttpApi.make("fud").add(PaymentsGroup) {}

