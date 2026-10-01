import { afterEach, expect, test, vi } from "vitest";
import { formatAmount } from "../app/money";

afterEach(() => {
  vi.restoreAllMocks();
});

test("formatAmount reads hundredths even where Intl gives IDR no decimals, as Chrome does", () => {
  const resolvedOptions = Intl.NumberFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.NumberFormat.prototype, "resolvedOptions").mockImplementation(function (
    this: Intl.NumberFormat,
  ) {
    const options = resolvedOptions.call(this);
    return options.currency === "IDR" ? { ...options, maximumFractionDigits: 0 } : options;
  });
  expect(formatAmount({ amountMinor: 3_300_000, currency: "IDR", direction: "debit" })).toBe(
    "−Rp 33.000",
  );
  expect(formatAmount({ amountMinor: 1_250, currency: "USD", direction: "credit" })).toBe(
    "+US$12,50",
  );
});
