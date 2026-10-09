import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { check, convex, names, shiftMonth, table, today, json } from "./runtime.mjs";

export async function seed(state) {
  const date = today();
  const month = date.slice(0, 7);
  const day = Number(date.slice(8));
  const rows = [];
  function transaction(offset, name, rupiah, group, options = {}) {
    const row = {
      counterparty: name,
      amountMinor: rupiah * 100,
      currency: "IDR",
      direction: "debit",
      occurredAt: Date.parse(
        `${shiftMonth(month, offset)}-${String(options.day ?? 1).padStart(2, "0")}T00:01:00+07:00`,
      ),
      parserId: "verification-fixture",
      ...options,
    };
    delete row.day;
    rows.push({ transaction: row, group });
  }
  for (let offset = -12; offset <= 0; offset++) {
    transaction(offset, names.history, 125000 + (offset + 12) * 1000, "groceries");
    if (offset < 0) transaction(offset, names.history, 900000, "groceries", { day: 28 });
    transaction(offset, names.rent, 750000, "rent");
  }
  transaction(0, names.education, 350000, "education");
  transaction(0, names.travel, 450000, "travel");
  transaction(0, names.big, 1500000, "shopping");
  transaction(0, names.suggestion, 45000, null);
  transaction(0, names.foreign, 12.5, "other", { currency: "USD" });
  transaction(0, names.own, 2000000, "own");
  transaction(0, names.grab, 32000, "transport");
  transaction(0, names.history, 12000, "groceries", { direction: "credit" });
  const emails = rows.map((_, i) => ({
    gmailMessageId: `verify-fiction-${i}`,
    from: "bank-fixture@example.invalid",
    subject: `Fictional verification Transaction ${i}`,
    receivedAt: rows[i].transaction.occurredAt,
    parse: { status: "unrecognized" },
  }));
  async function importTable(name, documents) {
    const file = join(state.temp, `${name}.jsonl`);
    await writeFile(file, documents.map((row) => JSON.stringify(row)).join("\n") + "\n", {
      mode: 0o600,
    });
    await convex(state, [
      "import",
      "--table",
      name,
      "--format",
      "jsonLines",
      "--replace",
      "-y",
      file,
    ]);
  }
  await importTable("inboundEmails", emails);
  const emailIds = new Map(
    (await table(state, "inboundEmails")).map((row) => [row.gmailMessageId, row._id]),
  );
  await importTable(
    "transactions",
    rows.map(({ transaction }, i) => ({
      ...transaction,
      emailId: emailIds.get(`verify-fiction-${i}`),
    })),
  );
  const grouped = new Map(
    rows
      .filter((row) => row.group)
      .map((row) => [
        row.transaction.counterparty.startsWith("GRAB*") ? "GRAB" : row.transaction.counterparty,
        row.group,
      ]),
  );
  await importTable(
    "payees",
    [...grouped].map(([name, group]) => ({ name, group })),
  );
  await importTable("grabReceipts", [
    {
      emailId: emailIds.get(
        `verify-fiction-${rows.findIndex((row) => row.transaction.counterparty === names.grab)}`,
      ),
      bookingCode: "A-VERIFYTRIP",
      kind: "ride",
      amountMinor: 3200000,
      currency: "IDR",
      from: "Demo Station",
      to: "Paper Garden",
    },
  ]);
  const stored = await table(state, "transactions");
  check(stored.length === rows.length, "Seed Transaction count differs.");
  const months = [
    ...new Set(
      stored.map((row) =>
        new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" })
          .format(new Date(row.occurredAt))
          .slice(0, 7),
      ),
    ),
  ].sort();
  check(months.length === 13, "Seed must span thirteen months.");
  const historical = rows.filter(
    (row) =>
      row.transaction.counterparty === names.history &&
      row.transaction.occurredAt < Date.parse(`${month}-01T00:00:00+07:00`),
  );
  const prior = Array.from({ length: 6 }, (_, i) => shiftMonth(month, -6 + i))
    .map((m) =>
      historical
        .filter((row) => {
          const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(
            new Date(row.transaction.occurredAt),
          );
          const lastDay = new Date(`${month}-01T00:00:00Z`);
          lastDay.setUTCMonth(lastDay.getUTCMonth() + 1);
          lastDay.setUTCDate(0);
          return (
            date.slice(0, 7) === m && (day === lastDay.getUTCDate() || Number(date.slice(8)) <= day)
          );
        })
        .reduce((sum, row) => sum + row.transaction.amountMinor, 0),
    )
    .sort((a, b) => a - b);
  const summary = {
    today: date,
    month,
    months,
    names,
    transactionCount: stored.length,
    expected: {
      spentMinor: 325200000,
      everydayMinor: 20200000,
      bigMinor: 305000000,
      groceriesUsualMinor: (prior[2] + prior[3]) / 2,
      priorMonths: 6,
      historyMonths: 13,
    },
    scaffolding:
      "Imported fictional Transactions reference unrecognized fixture Inbound Emails. No Parser or Gmail Sync coverage is claimed.",
  };
  await json(join(state.evidence, "seed.json"), summary);
  return summary;
}
