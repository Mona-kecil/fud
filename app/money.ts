import type { Doc } from "../convex/_generated/dataModel";

type Amount = Pick<Doc<"transactions">, "amountMinor" | "currency" | "direction">;

export function formatAmount(transaction: Amount) {
  const formatter = new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: transaction.currency,
    ...(transaction.currency === "IDR"
      ? { minimumFractionDigits: 0, maximumFractionDigits: 0 }
      : {}),
  });
  // Parsers store hundredths. Intl's currency digits vary by runtime; Chrome gives IDR none.
  return (
    (transaction.direction === "debit" ? "−" : "+") +
    formatter.format(transaction.amountMinor / 100)
  );
}
