import { expect, test } from "vitest";
import { pickOwnerExamples, type SavedPayee } from "../domain/payeeExamples";

const payee = (name: string, group: SavedPayee["group"], transactions = 1): SavedPayee => ({
  name,
  group,
  transactions,
});

test("takes one Payee per Group in turn so a rare Group is not crowded out", () => {
  const saved = [
    payee("WARUNG A", "food", 9),
    payee("WARUNG B", "food", 8),
    payee("WARUNG C", "food", 7),
    payee("KLINIK", "health"),
    payee("PLN", "bills"),
  ];
  expect(pickOwnerExamples(saved, new Set(), 4).map(({ name }) => name)).toEqual([
    "WARUNG A",
    "PLN",
    "KLINIK",
    "WARUNG B",
  ]);
});

test("orders a Group by Transaction count, then name", () => {
  const saved = [payee("B", "food", 2), payee("C", "food", 5), payee("A", "food", 2)];
  expect(pickOwnerExamples(saved, new Set()).map(({ name }) => name)).toEqual(["C", "A", "B"]);
});

test("leaves out My accounts and the names being asked about", () => {
  const saved = [
    payee("BCA SAVINGS", "own", 99),
    payee("ASKED", "food", 50),
    payee("KNOWN", "food", 1),
  ];
  expect(pickOwnerExamples(saved, new Set(["ASKED"])).map(({ name }) => name)).toEqual(["KNOWN"]);
});

test("stops at the limit and returns nothing for an Owner with no saved Payees", () => {
  const saved = Array.from({ length: 100 }, (_, i) => payee(`SHOP ${i}`, "shopping", i));
  expect(pickOwnerExamples(saved, new Set())).toHaveLength(60);
  expect(pickOwnerExamples([], new Set())).toEqual([]);
});
