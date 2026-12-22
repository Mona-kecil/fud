// V1's email fixtures, what V1's Parsers read in each, and the tune/test split.
import { readdirSync } from "node:fs";
import type { EmailPayload } from "../../../domain/emailPayload";
import { parseAttempt } from "../../../domain/parsers";
import { appleFixtures } from "../../../tests/fixtures/apple";
import { bcaQrisEmail, bcaVirtualAccountEmail } from "../../../tests/fixtures/bca";
import { bcaLayouts } from "../../../tests/fixtures/bca-layouts";
import { grabEmail, grabFixtures } from "../../../tests/fixtures/grab";
import {
  klikbcaFailedEmail,
  klikbcaPurchaseEmail,
  klikbcaRefundEmail,
} from "../../../tests/fixtures/klikbca";
import { incomingReceipt, onlineReceipt, walletReceipt } from "../../../tests/fixtures/receipt";
import { madeFixtures } from "./made.ts";

/** The account holders the fixtures name. JAMIE SAMPLE is a beneficiary in V1's, so not one. */
export const OWNER_NAMES = ["ALEX EXAMPLE", "NARA CONTOH", "Nora Vale"];

export type Group = "bca" | "klikbca" | "apple" | "grab" | "receipt" | "made";
export type Half = "tune" | "test";
export type Fixture = { name: string; group: Group; email: EmailPayload };

const fixtures: Fixture[] = [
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

const names = new Set(fixtures.map((fixture) => fixture.name));
const unused = readdirSync(new URL("../../../tests/fixtures/", import.meta.url))
  .filter((file) => file.endsWith(".html"))
  .map((file) => file.replace(/\.html$/, ""))
  .filter((name) => !names.has(name));
if (names.size !== fixtures.length || unused.length)
  throw new Error(`duplicate fixture names, or HTML fixtures without an entry: ${unused.join()}`);

export type ExpectedItem = {
  amountMinor: number;
  currency: string;
  direction: "in" | "out";
  counterparty?: string | undefined;
  occurredAt?: number | undefined;
  reference?: string | undefined;
  account?: string;
  /** The instant, the reference and the account must all be what the email prints. */
  exact?: boolean;
};

/** V1 read no receipt from these. Checked by hand against the total each one prints. */
const checkedByHand: Record<string, { amountMinor: number; currency: string }> = {
  "grab-food-id": { amountMinor: 8_095_000, currency: "IDR" },
  "grab-food-myr": { amountMinor: 4976, currency: "MYR" },
};

export function expectedFor({ name, group, email }: Fixture): ExpectedItem[] {
  const made = madeFixtures.find((fixture) => fixture.name === name);
  if (made) return made.expected;
  const { result } = parseAttempt(email);
  if (group === "grab") {
    // V1 kept the trip and no Transaction. V2 posts the receipt: the ride was paid some way.
    const paid = result.status === "grabReceipt" ? result.grabReceipt : checkedByHand[name];
    if (!paid) throw new Error(`no expected amount for ${name}`);
    return [{ amountMinor: paid.amountMinor, currency: paid.currency, direction: "out" }];
  }
  if (result.status !== "parsed") return [];
  const t = result.transaction;
  return [
    {
      amountMinor: t.amountMinor,
      currency: t.currency,
      direction: t.direction === "credit" ? "in" : "out",
      counterparty: t.counterparty,
      occurredAt: t.occurredAt,
      reference: t.reference,
    },
  ];
}

// The split is step 0's, seed and all, so each half's score compares with its baseline.
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function family(name: string): string {
  if (name.startsWith("apple-")) return "apple";
  const grab = /^grab-(ride|tip|food)/.exec(name);
  if (grab) return `grab-${grab[1]}`;
  return name.replace(/^bca-(?:en|id)-/, "bca-").replace(/-\d+$/, "");
}

function split(all: ReadonlyArray<string>): Map<string, Half> {
  const random = mulberry32(20261221);
  const families = new Map<string, string[]>();
  for (const name of [...all].sort())
    families.set(family(name), [...(families.get(family(name)) ?? []), name]);
  const halves = new Map<string, Half>();
  let dealt = 0;
  for (const key of [...families.keys()].sort()) {
    const members = families.get(key)!;
    for (let i = members.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [members[i], members[j]] = [members[j]!, members[i]!];
    }
    for (const member of members) halves.set(member, dealt++ % 2 === 0 ? "tune" : "test");
  }
  return halves;
}

const halves = split([...names]);

export const evalSet: ReadonlyArray<Fixture & { half: Half }> = [
  ...fixtures.map((fixture) => ({ ...fixture, half: halves.get(fixture.name)! })),
  ...madeFixtures.map((fixture) => ({ ...fixture, half: "tune" as const })),
];
