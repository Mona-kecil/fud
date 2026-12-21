import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpSchema, McpServer, Tool, Toolkit } from "effect/ai"
import { trustOwnerId } from "./door.ts"
import { AmountOutOfRange, NewPayment, ownerHeader, Payment } from "./model.ts"
import { CurrentOwner, Store } from "./services.ts"

const RecordPayment = Tool.make("record_payment", {
  description: "Record one payment for the signed-in Owner.",
  parameters: NewPayment,
  success: Payment,
  failure: AmountOutOfRange,
  failureMode: "return",
  dependencies: [CurrentOwner]
})

const Tools = Toolkit.make(RecordPayment)

class McpUnauthorized extends Schema.Error<McpUnauthorized>("McpUnauthorized")({
  ...McpSchema.McpErrorBase.fields,
  _tag: Schema.tag("McpUnauthorized"),
  code: Schema.tag(-32001)
}) {}

const OwnerAuth = McpServer.middleware<{ provides: CurrentOwner }>()((effect, { headers }) => {
  const owner = trustOwnerId(headers[ownerHeader])
  return owner === undefined
    ? Effect.fail(new McpUnauthorized({ message: `${ownerHeader} header missing` }))
    : Effect.provideService(effect, CurrentOwner, owner)
})

const ToolHandlers = Tools.toLayer(Effect.gen(function*() {
  const store = yield* Store
  return Tools.of({
    record_payment: (payment) =>
      store.record(payment).pipe(Effect.catchTag("StoreError", Effect.die))
  })
}))

const Registrations = McpServer.toolkit(Tools).pipe(
  Layer.provide(OwnerAuth.layer),
  Layer.provide(ToolHandlers)
)

export const McpStateful = McpServer.layerHttp({
  name: "fud-experiment",
  version: "0.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18],
  registrations: Registrations
})

export const McpStateless = McpServer.layerHttpRequestScoped({
  name: "fud-experiment",
  version: "0.0.0",
  path: "/mcp-stateless",
  protocols: [McpProtocol.v2026_07_28],
  registrations: Registrations
})
