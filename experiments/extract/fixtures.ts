import { readdirSync } from "node:fs";
import type { EmailPayload } from "../../domain/emailPayload";
import { appleFixtures } from "../../tests/fixtures/apple";
import { bcaQrisEmail, bcaVirtualAccountEmail } from "../../tests/fixtures/bca";
import { bcaLayouts } from "../../tests/fixtures/bca-layouts";
import { grabEmail, grabFixtures } from "../../tests/fixtures/grab";
import {
  klikbcaFailedEmail,
  klikbcaPurchaseEmail,
  klikbcaRefundEmail,
} from "../../tests/fixtures/klikbca";
import { incomingReceipt, onlineReceipt, walletReceipt } from "../../tests/fixtures/receipt";

export type Group = "bca" | "klikbca" | "apple" | "grab" | "receipt";
export type Fixture = { name: string; group: Group; email: EmailPayload; htmlFile?: string };

export const fixtures: Fixture[] = [
  ...bcaLayouts.map(({ name, email }) => ({ name, group: "bca" as const, email })),
  { name: "bca-qris", group: "bca", email: bcaQrisEmail },
  { name: "bca-virtual-account", group: "bca", email: bcaVirtualAccountEmail },
  { name: "klikbca-purchase", group: "klikbca", email: klikbcaPurchaseEmail },
  { name: "klikbca-refund", group: "klikbca", email: klikbcaRefundEmail },
  { name: "klikbca-failed", group: "klikbca", email: klikbcaFailedEmail },
  ...appleFixtures.map(({ name, email }) => ({
    name: `apple-${name}`,
    group: "apple" as const,
    email,
  })),
  ...[...grabFixtures.map(({ name }) => name), "food-id", "food-myr"].map((name) => ({
    name: `grab-${name}`,
    group: "grab" as const,
    email: grabEmail(name),
  })),
  { name: "receipt-wallet", group: "receipt", email: walletReceipt },
  { name: "receipt-online", group: "receipt", email: onlineReceipt },
  { name: "receipt-incoming", group: "receipt", email: incomingReceipt },
];

const fixtureDir = new URL("../../tests/fixtures/", import.meta.url);
const names = new Set(fixtures.map((fixture) => fixture.name));
if (names.size !== fixtures.length) throw new Error("duplicate fixture name");
const missing = readdirSync(fixtureDir)
  .filter((file) => file.endsWith(".html"))
  .map((file) => file.replace(/\.html$/, ""))
  .filter((name) => !names.has(name) && !names.has(`apple-${name.replace(/^apple-/, "")}`));
if (missing.length) throw new Error(`HTML fixtures without an eval entry: ${missing.join(", ")}`);
