import { readFileSync } from "node:fs";
import type { ParsedGrabReceipt } from "../../domain/parsers";

const address = (number: number) =>
  `Jl. Fable ${number}, Lantern District, Story City, Indonesia, 99999`;
const examples: {
  name: string;
  receipt: ParsedGrabReceipt;
}[] = [
  {
    name: "ride-2026",
    receipt: {
      bookingCode: "A-FICT26BOOK0004",
      kind: "ride",
      amountMinor: 1_200_000,
      currency: "IDR",
      from: "North Gate Lantern Mall",
      to: "Fable House",
    },
  },
  {
    name: "ride-2024",
    receipt: {
      bookingCode: "A-FICT26BOOK0003",
      kind: "ride",
      amountMinor: 1_050_000,
      currency: "IDR",
      from: "Willow Market",
      to: "Maple Court",
    },
  },
  ...(
    [
      ["tip-en", "A-FICT26BOOK0005", 1_000_000, 1, 2],
      ["tip-id-ride", "A-FICT26BOOK0009", 500_000, 8, 9],
      ["tip-id-car-plus", "A-FICT26BOOK0006", 1_000_000, 3, 4],
      ["tip-id-express", "A-FICT26BOOK0007", 1_000_000, 5, 2],
      ["tip-id-food", "A-FICT26BOOK0008", 500_000, 6, 7],
    ] as const
  ).map(([name, bookingCode, amountMinor, from, to]) => ({
    name,
    receipt: {
      bookingCode,
      kind: "tip" as const,
      amountMinor,
      currency: "IDR",
      from: address(from),
      to: address(to),
    },
  })),
];

export const grabEmail = (name: string) => ({
  gmailMessageId: `fictional-grab-${name}`,
  from: "Grab <no-reply@grab.com>",
  subject: "Your Grab E-Receipt",
  receivedAt: Date.parse("2026-10-02T12:40:00+07:00"),
  html: readFileSync(new URL(`./grab-${name}.html`, import.meta.url), "utf8"),
});

export const grabFixtures = examples.map((example) => ({
  ...example,
  email: grabEmail(example.name),
}));
