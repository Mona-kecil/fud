import { expect, test } from "vitest";
import { warm } from "./warm.ts";

test("the warm-up reaches the end of the plan and makes a row", () => {
  expect(warm().map((edit) => edit.op === "create" && edit.entity)).toContain("transaction");
});
