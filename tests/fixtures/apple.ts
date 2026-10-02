import { readFileSync } from "node:fs";

const examples = [
  { name: "receipt", day: 14, amountMinor: 27_500_000, counterparty: "Lantern Notes" },
  { name: "invoice-device", day: 15, amountMinor: 6_300_000, counterparty: "iCloud" },
  { name: "placeholder", day: 16, amountMinor: 8_100_000, counterparty: "iCloud" },
  { name: "app-store", day: 17, amountMinor: 2_850_000, counterparty: "Star Orchard" },
  {
    name: "services",
    day: 18,
    amountMinor: 4_750_000,
    counterparty: "Fictional Music Subscription",
  },
  {
    name: "icloud",
    day: 19,
    amountMinor: 5_850_000,
    counterparty: "iCloud+ with 500 GB of storage",
  },
  {
    name: "vat-invoice",
    day: 20,
    amountMinor: 2_750_000,
    counterparty: "iCloud+ with 500 GB of storage",
  },
];

export const appleFixtures = examples.map(({ name, day, amountMinor, counterparty }, index) => ({
  name,
  email: {
    gmailMessageId: `fictional-apple-${name}`,
    from: "Nora Vale <nora@gmail.example.com>",
    subject: `Fwd: Your ${index === 0 ? "receipt" : "invoice"} from Apple.`,
    receivedAt: Date.UTC(2023, 3, 2, 5, 6, 7),
    html: readFileSync(new URL(`./apple-${name}.html`, import.meta.url), "utf8"),
  },
  transaction: {
    amountMinor,
    currency: "IDR",
    direction: "debit" as const,
    counterparty,
    occurredAt: Date.UTC(2023, 1, day - 1, 17, 12, 34),
    reference: `apple:FICT23A00${index + 1}`,
  },
}));
