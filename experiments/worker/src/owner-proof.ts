import { Effect } from "effect"
import { systemOwner } from "./door.ts"
import { CurrentOwner, Store } from "./services.ts"
import { StoreMemory } from "./store-memory.ts"

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false

const read = Effect.gen(function*() {
  const store = yield* Store
  return yield* store.summary()
}).pipe(Effect.provide(StoreMemory))

const _onlyOwnerMissing: Equals<Effect.Services<typeof read>, CurrentOwner> = true

export const withOwner = read.pipe(
  Effect.provideService(CurrentOwner, systemOwner("alice")),
  Effect.runPromise
)
