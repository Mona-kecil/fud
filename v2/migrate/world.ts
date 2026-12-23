// One invented record that holds every shape the mapping handles.
import {
  ALICE,
  ASOF,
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
  payment,
  rules,
  tx,
  wib,
} from "./testing.ts";

const netflix = (month: number) =>
  payment(`n${month}`, {
    counterparty: "Netflix Rekaan",
    occurredAt: wib(`2026-0${month}-05T10:00:00`),
    amountMinor: 15_900_000,
  });

export const world = merge(
  payment("warung", { reference: "REF-1" }),
  payment("june-end", { occurredAt: wib("2026-06-30T23:59:59"), amountMinor: 111_100 }),
  payment("july-start", { occurredAt: wib("2026-07-01T00:00:00"), amountMinor: 222_200 }),
  payment("refund", { direction: "credit", counterparty: "Toko Khayalan", amountMinor: 500_000 }),
  payment("refund-bare", { direction: "credit", counterparty: "Rupa Rekaan" }),
  payment("salary", { direction: "credit", receivedMoney: 1, counterparty: "PT Khayalan" }),
  payment("own-in", { direction: "credit", receivedMoney: 1, counterparty: "Tabungan Rekaan" }),
  payment("own-out", { counterparty: "Tabungan Rekaan", bankTransfer: 1 }),
  payment("dollar", { currency: "USD", amountMinor: 1_250, counterparty: "Awan Rekaan" }),
  payment("dinar", { currency: "KWD", amountMinor: 123_450, counterparty: "Awan Rekaan" }),
  payment("yen", { currency: "JPY", amountMinor: 150_000, counterparty: "Awan Rekaan" }),
  payment("gone-owner", { deletedAt: wib("2026-09-01T00:00:00"), deletedBy: "owner" }),
  payment("gone-agent", {
    deletedAt: wib("2026-09-02T00:00:00"),
    deletedBy: "mcp",
    deletedConsentId: "consent-1",
  }),
  netflix(3),
  netflix(4),
  netflix(5),
  {
    inboundEmails: [
      email({ _id: "copy", parse: parsedTo("warung") }),
      email({ _id: "dinar-mail", parse: parsedTo("dinar") }),
      email({ _id: "junk" }),
      email({ _id: "broken", parse: JSON.stringify({ status: "failed", reason: "Rusak." }) }),
      email({ _id: "ride", parse: parsedTo("grab-ride") }),
      email({ _id: "tip", parse: parsedTo("grab-tip") }),
      email({
        _id: "ride-receipt",
        parse: JSON.stringify({ status: "grabReceipt", grabReceiptId: "r1" }),
      }),
      email({
        _id: "tip-receipt",
        parse: JSON.stringify({ status: "grabReceipt", grabReceiptId: "r2" }),
      }),
    ],
    transactions: [
      tx({ _id: "grab-ride", emailId: "ride", counterparty: "GRAB* A-REKAAN1", amountMinor: 1_800_000 }),
      tx({ _id: "grab-tip", emailId: "tip", counterparty: "GRAB* A-REKAAN1", amountMinor: 500_000 }),
      tx({ _id: "spoken", sourceId: "voice", parserId: "ingest:voice", counterparty: "Kopi Rekaan" }),
    ],
    grabReceipts: [
      grabReceipt({ _id: "r1", emailId: "ride-receipt" }),
      grabReceipt({
        _id: "r2",
        emailId: "tip-receipt",
        kind: "tip",
        amountMinor: 500_000,
        from: "Jalan Cerita 1, Kota Dongeng",
        to: "Jalan Cerita 2, Kota Dongeng",
      }),
    ],
    mcpGrants: [grant()],
    ingestionSources: [
      ingestion({
        id: "voice",
        kind: "voice",
        consentId: "consent-1",
        status: "committed",
        transactionId: "spoken",
        extraction: draft({ counterparty: "Kopi Rekaan", notes: "Dua gelas" }),
      }),
      ingestion({ id: "open", extraction: draft({ reference: "REF-1", notes: "Titipan" }) }),
      ingestion({ id: "dropped", status: "rejected" }),
    ],
    payees: [
      payee("WARUNG REKAAN", "bills"),
      payee("TOKO KHAYALAN", "shopping"),
      payee("TABUNGAN REKAAN", "own"),
    ],
    payeeAiGroups: [
      guess("PT KHAYALAN", { suggestion: "other" }),
      guess("RUPA REKAAN", { group: "gifts", suggestion: "gifts" }),
    ],
    repeatingPaymentEnds: [
      {
        userId: ALICE,
        name: "NETFLIX REKAAN",
        currency: "IDR",
        lastPaidAt: wib("2026-05-05T10:00:00"),
      },
    ],
    ownerSpendingRules: [rules(1, 500_000), rules(2, 750_000, { consentId: "consent-1" })],
    groupChangeBatches: [
      batch("b1", 1, [{ payeeKey: "WARUNG REKAAN", from: null, to: "rent" }]),
      batch("b2", 2, [{ payeeKey: "TOKO KHAYALAN", from: null, to: "health" }]),
      batch("b3", 3, [{ payeeKey: "TOKO KHAYALAN", from: "health", to: "shopping" }]),
    ],
    gmailConnections: [
      gmailConnection(ALICE, { sources: '["bca","klikbca","grab","apple","receipts"]' }),
    ],
    ownerAnalytics: [{ userId: ALICE, enabled: 0 }],
  },
  // Bob reuses Alice's ids.
  payment("warung", { userId: BOB, counterparty: "Kedai Fiksi", amountMinor: 900_000 }),
  {
    payees: [payee("KEDAI FIKSI", "transport", BOB)],
    mcpGrants: [grant("consent-1", BOB, { access: "read" })],
    // Bob's V1 run was cut short, a page in.
    gmailConnections: [
      gmailConnection(BOB, {
        consentFrom: ASOF - 90 * 86_400_000,
        syncedThrough: ASOF - 3 * 86_400_000,
        lastError: "temporary",
        runId: "v1-run",
        runFrom: 1,
        runThrough: 2,
        pageToken: "v1-page",
        leaseToken: "v1-lease",
        leaseUntil: 3,
      }),
    ],
  },
);
