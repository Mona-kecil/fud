import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect } from "vitest";
import { payeeKey as v1Key } from "../../domain/payee";
import { payeeKey } from "../core/resolve.ts";

const name = gen
  .array(
    gen.constantFrom("Grab", "grab", "GRAB*", "*", " ", "  ", "\t", "A-7XY", "Warung", "é", "ß"),
    { maxLength: 6 },
  )
  .map((parts) => parts.join(""));

propTest(
  "a new row groups under the key V1 gave the same name",
  property(name, (counterparty, cx) => {
    const key = v1Key(counterparty);
    cx.collect(key === "GRAB" ? "grab" : "other");
    expect(payeeKey(counterparty)).toBe(key);
  }).cover("grab", 5),
);
