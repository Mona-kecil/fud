import { Effect, Layer } from "effect"
import { AmountOutOfRange, type Payment } from "./model.ts"
import { CurrentOwner, Store } from "./services.ts"

const MAX = 1_000_000_000

export const StoreMemory = Layer.sync(Store, () => {
  const byOwner = new Map<string, Array<Payment>>()
  return Store.of({
    summary: () =>
      Effect.gen(function*() {
        const owner = yield* CurrentOwner
        const rows = byOwner.get(owner.id) ?? []
        return {
          owner: owner.id,
          month: new Date().toISOString().slice(0, 7),
          spent: rows.reduce((sum, row) => sum + row.amount, 0),
          count: rows.length
        }
      }),
    record: (payment) =>
      Effect.gen(function*() {
        const owner = yield* CurrentOwner
        if (payment.amount > MAX) return yield* new AmountOutOfRange({ max: MAX })
        const row: Payment = { id: crypto.randomUUID(), ...payment }
        byOwner.set(owner.id, [...(byOwner.get(owner.id) ?? []), row])
        return row
      })
  })
})
