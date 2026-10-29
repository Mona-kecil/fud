import { expect, test } from "vitest";
import { formatUnsignedAmount, netAmount } from "../app/money";

test("transaction amounts retain hundredths, currency and refund signs", () => {
  expect(formatUnsignedAmount(3_300_000)).toBe("Rp 33.000");
  expect(formatUnsignedAmount(1_250, "USD")).toBe("US$12,50");
  expect(netAmount(-3_300_000)).toBe("−Rp 33.000");
  expect(netAmount(1_250, "USD")).toBe("US$12,50");
});
