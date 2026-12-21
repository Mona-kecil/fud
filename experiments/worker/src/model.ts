import { Schema } from "effect"

export const ownerHeader = "x-owner"

export const NewPayment = Schema.Struct({
  counterparty: Schema.String.check(Schema.isMinLength(1)),
  amount: Schema.Int.check(Schema.isGreaterThan(0))
})
export type NewPayment = typeof NewPayment.Type

export const Payment = Schema.Struct({
  id: Schema.String,
  counterparty: Schema.String,
  amount: Schema.Int
})
export type Payment = typeof Payment.Type

export const Summary = Schema.Struct({
  owner: Schema.String,
  month: Schema.String,
  spent: Schema.Int,
  count: Schema.Int
})
export type Summary = typeof Summary.Type

export class AmountOutOfRange extends Schema.TaggedError<AmountOutOfRange>()(
  "AmountOutOfRange",
  { max: Schema.Int },
  { httpApiStatus: 422 }
) {}

export class Unauthorized extends Schema.TaggedError<Unauthorized>()(
  "Unauthorized",
  { message: Schema.String },
  { httpApiStatus: 401 }
) {}

export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {
  reason: Schema.String
}) {}

export class InvalidInput extends Schema.TaggedError<InvalidInput>()(
  "InvalidInput",
  { kind: Schema.String, issues: Schema.String },
  { httpApiStatus: 400 }
) {}
