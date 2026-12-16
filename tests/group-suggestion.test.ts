import { expect, test } from "vitest";
import { resolveCategories, suggestGroup } from "../domain/groupSuggestion";
import type { GroupId } from "../domain/groups";

test("similar Payees cast one vote each and a sole winner takes precedence over keywords", () => {
  const payees = new Map<string, GroupId>([
    ["LANTERN MAPLE NORTH", "shopping"],
    ["LANTERN SOUTH", "shopping"],
    ["MAPLE WEST", "health"],
  ]);
  expect(suggestGroup("LANTERN MAPLE KOPI", payees)).toBe("shopping");
  expect(payees.size).toBe(3);
});

test("a tie between Groups falls through to keywords or null", () => {
  const payees = new Map<string, GroupId>([
    ["LANTERN NORTH", "shopping"],
    ["LANTERN SOUTH", "health"],
  ]);
  expect(suggestGroup("LANTERN KOPI", payees)).toBe("food");
  expect(suggestGroup("LANTERN EAST", payees)).toBeNull();
});

test("My accounts Payees cast no vote", () => {
  const payees = new Map<string, GroupId>([["LANTERN NORTH", "own"]]);
  expect(suggestGroup("LANTERN EAST", payees)).toBeNull();
  expect(suggestGroup("LANTERN KOPI", payees)).toBe("food");
  payees.set("LANTERN SOUTH", "health");
  expect(suggestGroup("LANTERN KOPI", payees)).toBe("health");
});

test.each(["INDONESIA", "PT", "TBK", "TOKO", "JAKARTA", "MALL", "BANK", "X123", "1234"])(
  "generic, short, or digit-bearing word %s gives no vote",
  (word) => {
    expect(suggestGroup(`${word} LANTERN`, new Map([[`${word} MAPLE`, "shopping"]]))).toBeNull();
  },
);

test.each([
  ["RS LANTERN", "health"],
  ["PURSE LANTERN", null],
  ["LANTERN-CAFE", "food"],
  ["LANTERN CAFEINE", null],
  ["LANTERN RANCH MARKET", "groceries"],
  ["LANTERN BLUE BIRD", "transport"],
  ["LANTERN CASH WITHDRAWAL", "wallets"],
  ["LANTERN KIMIA FARMA", "health"],
  ["LANTERN UNIVERSITAS", "education"],
  ["LANTERN KOST", "rent"],
  ["LANTERN PLN", "bills"],
  ["LANTERN HOTEL", "travel"],
  ["LANTERN UNIQLO", "shopping"],
  ["LANTERN NETFLIX", "subscriptions"],
  ["LANTERN BARBER", "personal"],
  ["LANTERN CINEMA", "entertainment"],
  ["LANTERN ASURANSI", "insurance"],
  ["LANTERN ZAKAT", "gifts"],
  ["LANTERN PAJAK", "fees"],
] as const)("keyword boundaries in %s suggest %s", (name, group) => {
  expect(suggestGroup(name, new Map())).toBe(group);
});

test.each([
  ["APOTEK LANTERN KOPI", "health"],
  ["KOPI LANTERN APOTEK", "food"],
  ["BLUE BIRD LANTERN HOTEL", "transport"],
  ["HOTEL LANTERN BLUE BIRD", "travel"],
] as const)("the earliest keyword wins in %s", (name, group) => {
  expect(suggestGroup(name, new Map())).toBe(group);
});

test("a Payee with no matching words or keywords has no suggestion", () => {
  expect(suggestGroup("LANTERN MAPLE", new Map([["WILLOW BIRCH", "shopping"]]))).toBeNull();
});

test("a grouped Payee has no suggestion, including My accounts", () => {
  for (const group of ["food", "own"] as const)
    expect(suggestGroup("LANTERN KOPI", new Map([["LANTERN KOPI", group]]))).toBeNull();
});

test("only clear local matches appear automatically and corrections always win", () => {
  const saved = new Map<string, GroupId>([
    ["NORTH MARKET", "shopping"],
    ["NORTH SHOP", "shopping"],
    ["KOPI HOME", "own"],
    ["MAPLE CAFE", "health"],
    ["GRAB", "travel"],
  ]);
  const names = [
    "North boutique",
    "Kopi Corner",
    "Kopi home",
    "GRAB* X987",
    "North Cafe",
    "Kopi Hotel",
    "Market Booth",
    "Old Town",
    "Maple Clinic",
  ];
  const { effective, suggestions } = resolveCategories(
    names.map((counterparty) => ({ counterparty })),
    saved,
  );
  expect(effective.get("NORTH BOUTIQUE")).toBe("shopping");
  expect(effective.get("KOPI CORNER")).toBe("food");
  expect(effective.get("KOPI HOME")).toBe("own");
  expect(effective.get("GRAB")).toBe("travel");
  expect([...suggestions.keys()]).not.toContain("GRAB");
  for (const key of ["NORTH CAFE", "KOPI HOTEL", "MARKET BOOTH", "OLD TOWN", "MAPLE CLINIC"])
    expect(effective.has(key)).toBe(false);
  expect(suggestions.get("MARKET BOOTH")).toBe("shopping");
  expect(saved.size).toBe(5);
});

test("inferred categories never vote, leak between Owners or depend on transaction order", () => {
  const rows = ["Kopi Sunrise", "Nasi Sunrise", "Sunrise", "Nasi Sunrise"].map((counterparty) => ({
    counterparty,
  }));
  const first = resolveCategories(rows, new Map());
  expect(first.effective.has("SUNRISE")).toBe(false);
  expect(first).toEqual(resolveCategories(rows.toReversed(), new Map()));
  expect(resolveCategories(rows, new Map([["SUNRISE", "own"]])).effective.get("SUNRISE")).toBe(
    "own",
  );
  expect(first.effective.has("SUNRISE")).toBe(false);
});

test("automatic guesses never assign My accounts even with matching words or hints", () => {
  const saved = new Map<string, GroupId>([
    ["VAULT SAVINGS ONE", "own"],
    ["VAULT SAVINGS TWO", "own"],
  ]);
  const hints = {
    confirmed: new Set(saved.keys()),
    automatic: new Map<string, GroupId>([["VAULT SAVINGS THREE", "own"]]),
    suggested: new Map<string, GroupId>(),
  };
  const { effective, suggestions } = resolveCategories(
    [{ counterparty: "VAULT SAVINGS THREE" }],
    saved,
    hints,
  );
  expect(effective.has("VAULT SAVINGS THREE")).toBe(false);
  expect(suggestions.has("VAULT SAVINGS THREE")).toBe(false);
});

test("a suggested hint is offered, never applied, and loses to a keyword or a saved Payee", () => {
  const hints = {
    confirmed: new Set<string>(),
    automatic: new Map<string, GroupId>(),
    suggested: new Map<string, GroupId>([
      ["JUMPSTART", "food"],
      ["KOPI SENJA", "shopping"],
      ["SAVED SHOP", "food"],
    ]),
  };
  const saved = new Map<string, GroupId>([["SAVED SHOP", "bills"]]);
  const { effective, suggestions } = resolveCategories(
    [{ counterparty: "Jumpstart" }, { counterparty: "Kopi Senja" }, { counterparty: "Saved Shop" }],
    saved,
    hints,
  );
  expect(suggestions.get("JUMPSTART")).toBe("food");
  expect(effective.has("JUMPSTART")).toBe(false);
  expect(suggestions.get("KOPI SENJA")).toBe("food");
  expect(effective.get("KOPI SENJA")).toBe("food");
  expect(suggestions.has("SAVED SHOP")).toBe(false);
  expect(effective.get("SAVED SHOP")).toBe("bills");
});
