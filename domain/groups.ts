export const groups = [
  { id: "food", label: "Food & drink", repeats: false },
  { id: "groceries", label: "Groceries", repeats: false },
  { id: "transport", label: "Transport", repeats: false },
  { id: "shopping", label: "Shopping", repeats: false },
  { id: "personal", label: "Personal care", repeats: true },
  { id: "entertainment", label: "Entertainment", repeats: false },
  { id: "subscriptions", label: "Subscriptions", repeats: true },
  { id: "bills", label: "Bills", repeats: true },
  { id: "rent", label: "Rent", repeats: true },
  { id: "insurance", label: "Insurance", repeats: true },
  { id: "health", label: "Health", repeats: true },
  { id: "travel", label: "Travel", repeats: true },
  { id: "education", label: "Education", repeats: true },
  { id: "gifts", label: "Gifts & donations", repeats: true },
  { id: "fees", label: "Fees & taxes", repeats: true },
  { id: "wallets", label: "Cash & e-wallets", repeats: false },
  { id: "people", label: "People", repeats: true },
  { id: "own", label: "My accounts", repeats: false },
  { id: "other", label: "Other", repeats: true },
] as const;

export type GroupId = (typeof groups)[number]["id"];
