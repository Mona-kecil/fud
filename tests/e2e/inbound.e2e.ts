import { randomUUID } from "node:crypto";
import { expect, inject, test } from "vitest";
import type { Doc } from "../../convex/_generated/dataModel";
import type { EmailPayload } from "../../convex/emailPayload";
import { convex, testKey } from "./backend";
import { bcaQrisEmail, bcaQrisTransaction } from "../fixtures/bca";

const backend = inject("backend");
const runId = randomUUID();
function email(label: string) {
  return {
    gmailMessageId: `fud-e2e-${runId}-${label}`,
    from: "notification@example.com",
    subject: "Bank receipt",
    receivedAt: Date.now(),
    text: "A fictional receipt from an unrecognized sender.",
  };
}
function post(payload: EmailPayload, key = testKey) {
  return fetch(backend.endpoint, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}
async function rows(id: string) {
  const output = await convex(backend.cwd, [
    "data",
    "inboundEmails",
    "--format",
    "json",
    "--limit",
    "100",
  ]);
  // The CLI writes no JSON when the table has no rows.
  const data: Doc<"inboundEmails">[] = output.trim() ? JSON.parse(output) : [];
  return data.filter((row) => row.gmailMessageId === id);
}

test("wrong key returns 401 and stores no email", async () => {
  const payload = email("wrong-key");
  expect((await post(payload, "wrong-placeholder")).status).toBe(401);
  expect(await rows(payload.gmailMessageId)).toEqual([]);
});

test("valid email returns 202, stays unrecognized and deduplicates on repeat", async () => {
  const payload = email("valid");
  expect((await post(payload)).status).toBe(202);
  const first = await rows(payload.gmailMessageId);
  expect(first).toHaveLength(1);
  expect(first[0]).toMatchObject({ ...payload, parse: { status: "unrecognized" } });
  expect((await post(payload)).status).toBe(202);
  expect(await rows(payload.gmailMessageId)).toEqual(first);
});

test("a QRIS journal returns 202 and stores a linked Transaction", async () => {
  const payload = { ...bcaQrisEmail, gmailMessageId: email("qris").gmailMessageId };
  expect((await post(payload)).status).toBe(202);
  const stored = await rows(payload.gmailMessageId);
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ ...payload, parse: { status: "parsed" } });
  const output = await convex(backend.cwd, [
    "data",
    "transactions",
    "--format",
    "json",
    "--limit",
    "100",
  ]);
  const transactions: Doc<"transactions">[] = JSON.parse(output);
  const linked = transactions.filter((transaction) => transaction.emailId === stored[0]._id);
  expect(linked).toHaveLength(1);
  expect(linked[0]).toMatchObject({
    ...bcaQrisTransaction,
    parserId: "bca-internet-transaction-journal",
  });
  expect(stored[0].parse).toEqual({ status: "parsed", transactionId: linked[0]._id });
});

test("body over 256 KiB returns 413 and stores no email", async () => {
  const payload = { ...email("oversize"), text: "é".repeat(128 * 1024) };
  expect(Buffer.byteLength(JSON.stringify(payload))).toBeGreaterThan(256 * 1024);
  expect((await post(payload)).status).toBe(413);
  expect(await rows(payload.gmailMessageId)).toEqual([]);
});
