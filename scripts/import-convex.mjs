import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { groups } from "../domain/groups.ts";
import { payeeKey } from "../domain/payee.ts";

const [directory, owner, mailbox, destination] = process.argv.slice(2);
if (!directory || !owner || !mailbox || !destination) {
  console.error(
    "Usage: node scripts/import-convex.mjs <unpacked-export> <workos-user-id> <gmail-address> <output.sql>",
  );
  process.exit(1);
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(destination);
if (output.startsWith(root + sep) && !output.startsWith(resolve(root, ".verify") + sep))
  throw new Error("Write private migration SQL outside the repo or inside ignored .verify/.");
if (!/^user_[a-z\d_]+$/i.test(owner) || !/^[a-z\d.!#$%&'*+/=?^_`{|}~-]+@[a-z\d.-]+$/i.test(mailbox))
  throw new Error("Provide a WorkOS user id and Gmail address.");

const quote = (value) =>
  value === null
    ? "NULL"
    : typeof value === "number"
      ? String(value)
      : `'${String(value).replaceAll("'", "''")}'`;
const string = (row, key) => {
  if (typeof row[key] !== "string" || !row[key]) throw new Error(`Invalid ${key} in export.`);
  return row[key];
};
const integer = (row, key) => {
  if (!Number.isSafeInteger(row[key]) || row[key] < 0) throw new Error(`Invalid ${key} in export.`);
  return row[key];
};
const creationTime = (row) => {
  const value = row._creationTime ?? 0;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    throw new Error("Invalid creation timestamp in export.");
  return value;
};
async function table(name, required = false) {
  let text;
  try {
    text = await readFile(resolve(directory, name, "documents.jsonl"), "utf8");
  } catch (error) {
    if (!required && error.code === "ENOENT") return [];
    throw new Error(`Cannot read ${name}/documents.jsonl.`);
  }
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => {
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        throw new Error(`Invalid ${name} JSONL.`);
      }
      if (typeof row !== "object" || row === null || Array.isArray(row))
        throw new Error(`Invalid ${name} export.`);
      return row;
    });
}

const names = [
  "inboundEmails",
  "transactions",
  "grabReceipts",
  "payees",
  "repeatingPaymentEnds",
  "pushSubscriptions",
  "monthAlerts",
];
const [emails, transactions, receipts, payees, ends, subscriptions, alerts] = await Promise.all(
  names.map((name, index) => table(name, index < 2)),
);
const emailIds = new Set(emails.map((row) => string(row, "_id")));
const transactionIds = new Set(transactions.map((row) => string(row, "_id")));
const receiptIds = new Set(receipts.map((row) => string(row, "_id")));
const statements = [
  "-- Private export: contains financial records. No Email Bodies or Gmail credentials.",
];
function insert(name, row, conflict) {
  const fields = Object.keys(row);
  statements.push(
    `INSERT INTO "${name}" (${fields.map((field) => `"${field}"`).join(",")}) VALUES (${fields.map((field) => quote(row[field])).join(",")}) ON CONFLICT (${conflict.map((field) => `"${field}"`).join(",")}) DO NOTHING;`,
  );
}
for (const row of emails) {
  const parse = row.parse;
  if (typeof parse !== "object" || parse === null) throw new Error("Invalid Parse Status.");
  let status;
  if (parse.status === "parsed" && transactionIds.has(parse.transactionId))
    status = { status: "parsed", transactionId: parse.transactionId };
  else if (parse.status === "grabReceipt" && receiptIds.has(parse.grabReceiptId))
    status = { status: "grabReceipt", grabReceiptId: parse.grabReceiptId };
  else if (parse.status === "unrecognized") status = { status: "unrecognized" };
  else if (parse.status === "failed")
    status = { status: "failed", reason: "Receipt could not be parsed." };
  else throw new Error("Parse Status points to a missing record.");
  if (typeof row.subject !== "string") throw new Error("Invalid subject in export.");
  insert(
    "inboundEmails",
    {
      userId: owner,
      _id: row._id,
      _creationTime: creationTime(row),
      mailbox: mailbox.toLowerCase(),
      gmailMessageId: string(row, "gmailMessageId"),
      from: string(row, "from"),
      subject: row.subject,
      receivedAt: integer(row, "receivedAt"),
      parse: JSON.stringify(status),
    },
    ["userId", "_id"],
  );
}
for (const row of transactions) {
  if (
    !emailIds.has(row.emailId) ||
    !["debit", "credit"].includes(row.direction) ||
    !/^[A-Z]{3}$/.test(row.currency)
  )
    throw new Error("Invalid Transaction or email link.");
  insert(
    "transactions",
    {
      userId: owner,
      _id: row._id,
      _creationTime: creationTime(row),
      emailId: row.emailId,
      amountMinor: integer(row, "amountMinor"),
      currency: row.currency,
      direction: row.direction,
      counterparty: string(row, "counterparty"),
      payeeKey: payeeKey(row.counterparty),
      occurredAt: integer(row, "occurredAt"),
      parserId: string(row, "parserId"),
      reference: row.reference === undefined ? null : string(row, "reference"),
    },
    ["userId", "_id"],
  );
}
for (const row of receipts) {
  if (!emailIds.has(row.emailId) || !["ride", "tip"].includes(row.kind))
    throw new Error("Invalid Grab Receipt or email link.");
  insert(
    "grabReceipts",
    {
      userId: owner,
      _id: row._id,
      emailId: row.emailId,
      bookingCode: string(row, "bookingCode"),
      kind: row.kind,
      amountMinor: integer(row, "amountMinor"),
      currency: string(row, "currency"),
      from: string(row, "from"),
      to: string(row, "to"),
    },
    ["userId", "_id"],
  );
}
for (const row of payees) {
  if (!groups.some(({ id }) => id === row.group)) throw new Error("Invalid Payee Group.");
  insert("payees", { userId: owner, name: string(row, "name"), group: row.group }, [
    "userId",
    "name",
  ]);
}
for (const row of ends)
  insert(
    "repeatingPaymentEnds",
    {
      userId: owner,
      name: string(row, "name"),
      currency: string(row, "currency"),
      lastPaidAt: integer(row, "lastPaidAt"),
    },
    ["userId", "name", "currency"],
  );
for (const row of subscriptions)
  insert(
    "pushSubscriptions",
    {
      userId: owner,
      endpoint: string(row, "endpoint"),
      p256dh: string(row, "p256dh"),
      auth: string(row, "auth"),
    },
    ["userId", "endpoint"],
  );
for (const row of alerts)
  insert(
    "monthAlerts",
    { userId: owner, month: string(row, "month"), sentAt: integer(row, "sentAt"), payload: null },
    ["userId", "month"],
  );

statements.push("-- Every matches value below must be 1 before cutover.");
for (const [index, rows] of [
  emails,
  transactions,
  receipts,
  payees,
  ends,
  subscriptions,
  alerts,
].entries())
  statements.push(
    `SELECT ${quote(names[index])} AS check_name, COUNT(*) AS actual, ${rows.length} AS expected, COUNT(*) = ${rows.length} AS matches FROM "${names[index]}" WHERE userId = ${quote(owner)};`,
  );
const groupMap = new Map(payees.map((row) => [row.name, row.group]));
const monthly = new Map();
for (const row of transactions) {
  const month = new Date(row.occurredAt + 7 * 60 * 60 * 1000).toISOString().slice(0, 7);
  const deposit = row.parserId === "bca-cash" && row.direction === "credit";
  const counted =
    !deposit && row.currency === "IDR" && groupMap.get(payeeKey(row.counterparty)) !== "own";
  monthly.set(
    month,
    (monthly.get(month) ?? 0) +
      (counted ? row.amountMinor * (row.direction === "debit" ? 1 : -1) : 0),
  );
}
for (const [month, expected] of monthly)
  statements.push(
    `SELECT ${quote(month)} AS month, COALESCE(SUM(CASE WHEN t.incoming=0 AND t.currency='IDR' AND COALESCE(p."group",'')!='own' THEN CASE WHEN t.direction='debit' THEN t.amountMinor ELSE -t.amountMinor END ELSE 0 END),0) = ${expected} AS matches FROM transactions t LEFT JOIN payees p ON p.userId=t.userId AND p.name=t.payeeKey WHERE t.userId=${quote(owner)} AND strftime('%Y-%m',t.occurredAt/1000,'unixepoch','+7 hours')=${quote(month)};`,
  );
await mkdir(dirname(output), { recursive: true, mode: 0o700 });
await writeFile(output, statements.join("\n") + "\n", { flag: "wx", mode: 0o600 });
console.log(
  `Prepared ${emails.length} Inbound Emails, ${transactions.length} Transactions and ${receipts.length} Grab Receipts. Bodies were not read. SQL and parity checks written to the private output file.`,
);
