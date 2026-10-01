import { randomUUID } from "node:crypto";
import { expect, inject, test } from "vitest";
import type { Doc, TableNames } from "../../convex/_generated/dataModel";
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
async function tableRows<TableName extends TableNames>(table: TableName) {
  const output = await convex(backend.cwd, ["data", table, "--format", "json", "--limit", "100"]);
  // The CLI writes no JSON when the table has no rows.
  return (output.trim() ? JSON.parse(output) : []) as Doc<TableName>[];
}
async function rows(id: string) {
  const data = await tableRows("inboundEmails");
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
  const { text, ...row } = payload;
  expect(first[0]).toMatchObject({ ...row, parse: { status: "unrecognized" } });
  expect(first[0]).not.toHaveProperty("text");
  expect(first[0]).not.toHaveProperty("html");
  const bodies = (await tableRows("emailBodies")).filter((body) => body.emailId === first[0]._id);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ text });
  expect((await post(payload)).status).toBe(202);
  expect(await rows(payload.gmailMessageId)).toEqual(first);
  expect((await tableRows("emailBodies")).filter((body) => body.emailId === first[0]._id)).toEqual(
    bodies,
  );
});

test("a QRIS journal returns 202 and stores a linked Transaction", async () => {
  const payload = { ...bcaQrisEmail, gmailMessageId: email("qris").gmailMessageId };
  expect((await post(payload)).status).toBe(202);
  const stored = await rows(payload.gmailMessageId);
  expect(stored).toHaveLength(1);
  const { html, ...row } = payload;
  expect(stored[0]).toMatchObject({ ...row, parse: { status: "parsed" } });
  expect(stored[0]).not.toHaveProperty("text");
  expect(stored[0]).not.toHaveProperty("html");
  const bodies = (await tableRows("emailBodies")).filter((body) => body.emailId === stored[0]._id);
  expect(bodies).toHaveLength(1);
  expect(bodies[0].html).toBeDefined();
  expect(bodies[0].html!.length).toBeLessThan(html.length / 4);
  const transactions = await tableRows("transactions");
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
