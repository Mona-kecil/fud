import { Effect } from "effect"
import { systemOwner } from "./door.ts"
import { NewPayment } from "./model.ts"
import { CurrentOwner, Store } from "./services.ts"
import { Schema } from "effect"

export const QueueMessage = Schema.Struct({ owner: Schema.String, payment: NewPayment })
export type QueueMessage = typeof QueueMessage.Type

export const consume = (body: unknown) =>
  Effect.gen(function*() {
    const message = yield* Schema.decodeUnknownEffect(QueueMessage)(body)
    const store = yield* Store
    const row = yield* store.record(message.payment).pipe(
      Effect.provideService(CurrentOwner, systemOwner(message.owner))
    )
    yield* Effect.log(`queue consumed: owner=${message.owner} payment=${row.id} amount=${row.amount}`)
  })

export const tick = Effect.gen(function*() {
  const store = yield* Store
  const row = yield* store.record({ counterparty: "cron", amount: 1 }).pipe(
    Effect.provideService(CurrentOwner, systemOwner("system-cron"))
  )
  yield* Effect.log(`scheduled tick: recorded ${row.id}`)
})
