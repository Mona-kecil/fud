import { v } from "convex/values";

export const groups = [
  { id: "food", label: "Food & drink" },
  { id: "groceries", label: "Groceries" },
  { id: "transport", label: "Transport" },
  { id: "shopping", label: "Shopping" },
  { id: "bills", label: "Bills" },
  { id: "rent", label: "Rent" },
  { id: "health", label: "Health" },
  { id: "travel", label: "Travel" },
  { id: "education", label: "Education" },
  { id: "wallets", label: "Cash & e-wallets" },
  { id: "people", label: "People" },
  { id: "own", label: "My accounts" },
  { id: "other", label: "Other" },
] as const;

export type GroupId = (typeof groups)[number]["id"];
export const groupValidator = v.union(...groups.map(({ id }) => v.literal(id)));
