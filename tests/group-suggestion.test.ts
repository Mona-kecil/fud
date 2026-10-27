import { expect, test } from "vitest";
import { suggestGroup } from "../domain/groupSuggestion";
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
