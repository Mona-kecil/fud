// Generated V1 records over small pools, so Payees, references and months collide often.
import { gen, type Gen } from "@anomaly/tear/pbt";
import {
  ALICE,
  BOB,
  batch,
  draft,
  email,
  gmailConnection,
  grabReceipt,
  grant,
  guess,
  ingestion,
  merge,
  parsedTo,
  payee,
  rules,
  tx,
  wib,
  type World,
} from "./testing.ts";
import { payeeKey } from "../../domain/payee";

const names = [
  "Warung Rekaan",
  "Kopi Rekaan",
  "Toko Khayalan",
  "GRAB* A-REKAAN1",
  "Cahaya Rekaan",
  "Tabungan Rekaan",
];
const keys = [...new Set(names.map(payeeKey))];
const saveable = ["food", "bills", "own", "people"] as const;
const guessable = ["shopping", "health"] as const;

/** Both sides of a WIB month and day boundary. */
const times = [
  wib("2026-05-05T10:00:00"),
  wib("2026-06-05T10:00:00"),
  wib("2026-06-30T23:59:59"),
  wib("2026-07-01T00:00:00"),
  wib("2026-07-05T10:00:00"),
];

const payment = gen.record({
  via: gen.constantFrom("email", "email", "manual", "voice", "import"),
  name: gen.constantFrom(...names),
  amount: gen.constantFrom(100, 250, 50_000, 500_000),
  currency: gen.constantFrom("IDR", "IDR", "IDR", "USD", "JPY"),
  kind: gen.constantFrom("debit", "debit", "debit", "refund", "incoming", "cash"),
  at: gen.constantFrom(...times),
  deleted: gen.constantFrom(null, null, null, "owner", "mcp"),
  reference: gen.constantFrom(null, null, "R1", "R2", "R3"),
  transfer: gen.bool(),
});

const owner = gen.record({
  payments: gen.array(payment, { maxLength: 4 }),
  /** Emails that share an earlier payment's reference. */
  copies: gen.array(gen.int({ min: 0, max: 4 }), { maxLength: 2 }),
  blanks: gen.array(gen.constantFrom("unrecognized", "failed"), { maxLength: 1 }),
  drafts: gen.array(
    gen.record({
      status: gen.constantFrom("draft", "draft", "rejected", "expired"),
      name: gen.constantFrom(...names),
      reference: gen.constantFrom(null, "R1"),
    }),
    { maxLength: 2 },
  ),
  saved: gen.array(gen.tuple(gen.constantFrom(...keys), gen.constantFrom(...saveable)), {
    maxLength: 3,
  }),
  guesses: gen.array(
    gen.tuple(gen.constantFrom(...keys), gen.constantFrom(...guessable), gen.bool()),
    { maxLength: 2 },
  ),
  batches: gen.array(
    gen.tuple(
      gen.constantFrom(...keys),
      gen.option(gen.constantFrom(...saveable)),
      gen.option(gen.constantFrom(...saveable)),
    ),
    { maxLength: 3 },
  ),
  alerts: gen.array(gen.constantFrom(250_000, 500_000), { maxLength: 2 }),
  end: gen.option(gen.int({ min: 0, max: 4 })),
  receipts: gen.array(gen.tuple(gen.constantFrom("ride", "tip"), gen.constantFrom(100, 250)), {
    maxLength: 2,
  }),
  gmail: gen.option(
    gen.array(gen.constantFrom("bca", "klikbca", "grab", "apple", "receipts"), {
      minLength: 1,
      maxLength: 3,
    }),
  ),
});

export type OwnerSpec = typeof owner extends Gen<infer Spec> ? Spec : never;

export const record = gen.record({ alice: owner, bob: gen.option(owner) });

const firstBy = <A>(items: ReadonlyArray<A>, key: (item: A) => string) => [
  ...new Map(items.map((item) => [key(item), item])).values(),
];

export function ownerWorld(userId: string, spec: OwnerSpec): World {
  const references = new Set<string>();
  const made = spec.payments.map((item, n) => {
    // V1 keeps one Transaction per reference.
    const reference =
      item.reference === null || references.has(item.reference) ? null : item.reference;
    if (reference !== null) references.add(reference);
    const id = `t${n}`;
    const via = item.via;
    const credit = item.kind !== "debit" && via !== "voice";
    const parserId = via === "email" ? (item.kind === "cash" ? "bca-cash" : "bca") : `ingest:${via}`;
    const row = tx({
      userId,
      _id: id,
      _creationTime: n + 0.25,
      emailId: via === "email" ? `e${n}` : null,
      sourceId: via === "email" ? null : `i${n}`,
      amountMinor: item.amount * 100,
      currency: item.currency,
      direction: credit ? "credit" : "debit",
      receivedMoney: credit && item.kind === "incoming" && via === "email" ? 1 : 0,
      counterparty: item.name,
      occurredAt: item.at,
      parserId,
      reference,
      bankTransfer: item.transfer ? 1 : 0,
      deletedAt: item.deleted && item.at + 86_400_000,
      deletedBy: item.deleted,
      deletedConsentId: item.deleted === "mcp" ? "consent-1" : null,
    });
    return { row, via, n };
  });

  const shared = made.filter(({ row }) => row["reference"] !== null);
  const copies = shared.length
    ? spec.copies.map((pick, n) =>
        email({ userId, _id: `c${n}`, parse: parsedTo(shared[pick % shared.length]!.row["_id"] as string) }),
      )
    : [];

  const emails = made
    .filter(({ via }) => via === "email")
    .map(({ row, n }) => email({ userId, _id: `e${n}`, parse: parsedTo(row["_id"] as string) }));
  const blanks = spec.blanks.map((status, n) =>
    email({
      userId,
      _id: `b${n}`,
      parse: JSON.stringify(status === "failed" ? { status, reason: "Rusak." } : { status }),
    }),
  );
  const receipts = spec.receipts.map(([kind, amount], n) => ({
    mail: email({
      userId,
      _id: `g${n}`,
      parse: JSON.stringify({ status: "grabReceipt", grabReceiptId: `r${n}` }),
    }),
    receipt: grabReceipt({
      userId,
      _id: `r${n}`,
      emailId: `g${n}`,
      kind,
      amountMinor: amount * 100,
      from: `Gerbang ${n}, Kota`,
      to: `Rumah ${n}, Kota`,
    }),
  }));

  const committed = made
    .filter(({ via }) => via !== "email")
    .map(({ row, via, n }) =>
      ingestion({
        userId,
        id: `i${n}`,
        kind: via,
        consentId: "consent-1",
        status: "committed",
        transactionId: row["_id"],
        extraction: draft({
          amountMinor: row["amountMinor"],
          currency: row["currency"],
          direction: row["direction"],
          counterparty: row["counterparty"],
          occurredAt: row["occurredAt"],
          notes: n % 2 ? "Catatan" : null,
        }),
      }),
    );
  const drafts = spec.drafts.map((item, n) =>
    ingestion({
      userId,
      id: `d${n}`,
      createdAt: n,
      status: item.status === "rejected" ? "rejected" : "draft",
      ...(item.status === "expired" ? { expiresAt: 1 } : {}),
      extraction: draft({ counterparty: item.name, reference: item.reference }),
    }),
  );

  const debits = made.filter(({ row }) => row["direction"] === "debit");
  const ended = spec.end === null || !debits.length ? null : debits[spec.end % debits.length]!.row;

  return merge({
    mcpGrants: [grant("consent-1", userId)],
    inboundEmails: [...emails, ...copies, ...blanks, ...receipts.map(({ mail }) => mail)],
    transactions: made.map(({ row }) => row),
    grabReceipts: receipts.map(({ receipt }) => receipt),
    ingestionSources: [...committed, ...drafts],
    payees: firstBy(spec.saved, ([name]) => name).map(([name, group]) =>
      payee(name, group, userId),
    ),
    payeeAiGroups: firstBy(spec.guesses, ([name]) => name).map(([name, group, sure]) =>
      guess(name, { userId, group: sure ? group : null, suggestion: group }),
    ),
    groupChangeBatches: spec.batches.map(([name, from, to], n) =>
      batch(`b${n}`, n + 1, [{ payeeKey: name, from, to }], { userId }),
    ),
    ownerSpendingRules: spec.alerts.map((alert, n) => rules(n + 1, alert, { userId })),
    repeatingPaymentEnds: ended
      ? [
          {
            userId,
            name: ended["payeeKey"],
            currency: ended["currency"],
            lastPaidAt: ended["occurredAt"],
          },
        ]
      : [],
    gmailConnections: spec.gmail
      ? [gmailConnection(userId, { sources: JSON.stringify([...new Set(spec.gmail)]) })]
      : [],
    ownerAnalytics: spec.gmail ? [{ userId, enabled: 0 }] : [],
  });
}

export const recordWorld = (spec: { alice: OwnerSpec; bob: OwnerSpec | null }): World =>
  merge(ownerWorld(ALICE, spec.alice), spec.bob ? ownerWorld(BOB, spec.bob) : {});
