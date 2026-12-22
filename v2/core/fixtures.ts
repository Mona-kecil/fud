import {
  Minor,
  type Category,
  type CategoryKind,
  type ExtractedItem,
  type Transaction,
} from "./model.ts";

export const blank: ExtractedItem = {
  amountText: "IDR 33,000.00",
  feeText: null,
  totalText: null,
  statedIdrText: null,
  dateText: null,
  timeText: null,
  direction: "out",
  parties: [],
  accountText: null,
  referenceText: null,
  bankTransfer: false,
  suggestedCategoryId: null,
  categorySure: false,
  itemText: null,
  note: null,
};

export const minor = (amount: number): Minor => Minor.make(amount);

export const row = (over: Partial<Transaction> = {}): Transaction => ({
  id: "t",
  sourceId: "s",
  itemIndex: 0,
  alsoSourceIds: [],
  status: "posted",
  pendingReason: null,
  occurredAt: 0,
  money: { amount: minor(100), currency: "IDR" },
  idr: null,
  direction: "out",
  payeeKey: "SHOP",
  counterparty: "Shop",
  accountId: null,
  categoryOverrideId: null,
  reference: null,
  bankTransfer: false,
  note: null,
  deletedAt: null,
  ...over,
});

export const category = (id: string, kind: CategoryKind): Category => ({
  id,
  label: id,
  kind,
  taxKind: null,
  inRepeatingPayments: true,
  archivedAt: null,
});

export const lookupOf = (
  categories: ReadonlyArray<Category>,
  payeeCategories: ReadonlyArray<readonly [string, string | null]> = [],
) => ({
  categories: new Map(categories.map((entry) => [entry.id, entry])),
  payeeCategories: new Map(payeeCategories),
});
