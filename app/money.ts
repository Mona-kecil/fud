type Amount = { amountMinor: number; currency: string; direction: "debit" | "credit" };

export function formatUnsignedAmount(amountMinor: number, currency = "IDR") {
  const formatter = new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency,
    ...(currency === "IDR" ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}),
  });
  // Parsers store hundredths. Intl's currency digits vary by runtime; Chrome gives IDR none.
  return formatter.format(Math.abs(amountMinor) / 100);
}

export function formatAmount(transaction: Amount) {
  return (
    (transaction.direction === "debit" ? "−" : "+") +
    formatUnsignedAmount(transaction.amountMinor, transaction.currency)
  );
}

export function netAmount(amountMinor: number, currency = "IDR") {
  return (amountMinor < 0 ? "−" : "") + formatUnsignedAmount(amountMinor, currency);
}
