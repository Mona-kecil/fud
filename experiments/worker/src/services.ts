import { Context, type Effect } from "effect"
import type { Owner } from "./door.ts"
import type { AmountOutOfRange, NewPayment, Payment, StoreError, Summary } from "./model.ts"

export class CurrentOwner extends Context.Service<CurrentOwner, Owner>()("fud/CurrentOwner") {}

export class Store extends Context.Service<Store, {
  readonly summary: () => Effect.Effect<Summary, StoreError, CurrentOwner>
  readonly record: (
    payment: NewPayment
  ) => Effect.Effect<Payment, AmountOutOfRange | StoreError, CurrentOwner>
}>()("fud/Store") {}
