// @vitest-environment node
import { applyMigrations, migrations } from "../scripts/local-schema.mjs";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Miniflare } from "miniflare";
import { expect, test } from "vitest";
import { defaultPreferences } from "../domain/preferences";
import { Ledger } from "../worker/ledger";

test("Convex import preserves scoped links and monthly totals on retry without reading bodies or sending Alerts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "fud-migration-"));
  const runtime = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('ok')}}",
    compatibilityDate: "2026-07-30",
    d1Databases: ["DB"],
  });
  try {
    const email = {
      _id: "old-email",
      _creationTime: 1,
      gmailMessageId: "old-gmail-id",
      from: "bca@bca.co.id",
      subject: "Internet Transaction Journal",
      receivedAt: Date.parse("2026-10-01T00:00:00+07:00"),
      parse: { status: "parsed", transactionId: "old-transaction" },
    };
    const transaction = {
      _id: "old-transaction",
      _creationTime: 2.5,
      emailId: email._id,
      amountMinor: 12300,
      currency: "IDR",
      direction: "debit",
      counterparty: "Lantern's; shop",
      occurredAt: email.receivedAt,
      parserId: "fixture",
      reference: "fixture-reference",
    };
    for (const [name, rows] of Object.entries({
      inboundEmails: [email],
      transactions: [transaction],
      payees: [{ name: "LANTERN'S; SHOP", group: "food" }],
      monthAlerts: [{ month: "2026-10", sentAt: email.receivedAt }],
    })) {
      await mkdir(join(directory, name));
      await writeFile(
        join(directory, name, "documents.jsonl"),
        rows.map((row) => JSON.stringify(row)).join("\n"),
      );
    }
    await mkdir(join(directory, "emailBodies"));
    await writeFile(
      join(directory, "emailBodies", "documents.jsonl"),
      "PRIVATE BODY, deliberately not JSON",
    );
    const output = join(directory, "import.sql");
    const { stdout } = await promisify(execFile)(process.execPath, [
      "scripts/import-convex.mjs",
      directory,
      "user_fixture",
      "fictional@gmail.example.com",
      output,
    ]);
    expect(stdout).not.toContain("PRIVATE BODY");
    const sql = await readFile(output, "utf8");
    expect(sql).not.toContain("PRIVATE BODY");
    expect((await stat(output)).mode & 0o777).toBe(0o600);
    const db = await runtime.getD1Database("DB");
    for (const file of migrations) {
      if (file === "0005_spending_rules.sql")
        await db
          .prepare("INSERT INTO ownerPreferences(userId,bigThresholdMinor,groups) VALUES (?, ?, ?)")
          .bind("existing", 12345, '["food"]')
          .run();
      if (file === "0006_transaction_receipts.sql") {
        await db
          .prepare(
            "INSERT INTO inboundEmails VALUES ('cash-owner','email',1,'id','mailbox','sender','subject',1,'{}')",
          )
          .run();
        await db
          .prepare(
            `INSERT INTO transactions (userId,_id,_creationTime,emailId,amountMinor,currency,direction,counterparty,payeeKey,occurredAt,parserId)
          VALUES ('cash-owner','deposit',1,'email',90000,'IDR','credit','Example','example',?,'bca-cash')`,
          )
          .bind(email.receivedAt)
          .run();
      }
      await applyMigrations(db, [file]);
    }
    const cashMonth = await new Ledger(db, "cash-owner").month({ month: "2026-10" });
    expect(cashMonth.spentMinor).toBe(0);
    expect(cashMonth.transactions).toMatchObject([{ direction: "credit", incoming: true }]);
    await db.prepare("DELETE FROM inboundEmails WHERE userId='cash-owner'").run();
    const existing = new Ledger(db, "existing");
    const fresh = new Ledger(db, "fresh");
    await existing.savePreferences({ groups: ["bills"] });
    await fresh.savePreferences({ groups: ["health"] });
    const legacyRead = (owner: string) =>
      db
        .prepare("SELECT bigThresholdMinor, groups FROM ownerPreferences WHERE userId = ?")
        .bind(owner)
        .first();
    expect(await legacyRead("existing")).toEqual({ bigThresholdMinor: 12345, groups: '["bills"]' });
    expect(await legacyRead("fresh")).toEqual({
      bigThresholdMinor: 80000000,
      groups: '["health"]',
    });
    await db
      .prepare(
        "INSERT INTO ownerPreferences (userId,bigThresholdMinor,groups) VALUES (?,?,?) ON CONFLICT(userId) DO UPDATE SET bigThresholdMinor=excluded.bigThresholdMinor,groups=excluded.groups",
      )
      .bind("existing", 12346, '["food"]')
      .run();
    expect(await existing.preferences()).toEqual({ onboarded: true, groups: ["food"] });
    expect((await existing.dashboard("2026-10", "2026-10-01")).preferences.groups).toEqual([
      "food",
    ]);
    await db
      .prepare(
        await readFile(new URL("../docs/retire-payment-threshold.sql", import.meta.url), "utf8"),
      )
      .run();
    await fresh.savePreferences({ groups: ["food"] });
    expect((await fresh.preferences()).groups).toEqual(["food"]);
    expect(
      await db.prepare("SELECT * FROM ownerPreferences WHERE userId = 'existing'").first(),
    ).toEqual({ userId: "existing", groups: '["food"]' });
    const statements = sql.split("\n").filter((line) => line && !line.startsWith("--"));
    for (let retry = 0; retry < 2; retry++) {
      const results = await db.batch(statements.map((statement) => db.prepare(statement)));
      const checks = results
        .flatMap(({ results }) => results)
        .filter((row) => typeof row === "object" && row !== null && "matches" in row);
      expect(checks).toHaveLength(8);
      expect(checks.every((row) => row.matches === 1)).toBe(true);
    }
    expect(
      await db
        .prepare("SELECT userId,emailId,counterparty,_creationTime FROM transactions")
        .first(),
    ).toEqual({
      userId: "user_fixture",
      emailId: "old-email",
      counterparty: "Lantern's; shop",
      _creationTime: 2.5,
    });
    const ledger = new Ledger(db, "user_fixture");
    expect(await ledger.preferences()).toEqual(defaultPreferences);
    expect((await ledger.month({ month: "2026-10" })).spentMinor).toBe(12300);
    await ledger.savePreferences({ groups: ["rent"] });
    expect((await ledger.month({ month: "2026-10" })).spentMinor).toBe(12300);
    expect(await db.prepare("SELECT payload FROM monthAlerts").first()).toEqual({ payload: null });
    expect(
      (await db.prepare("SELECT COUNT(*) AS n FROM gmailConnections").first<{ n: number }>())!.n,
    ).toBe(0);
    await expect(
      promisify(execFile)(process.execPath, [
        "scripts/import-convex.mjs",
        directory,
        "user_fixture",
        "fictional@gmail.example.com",
        output,
      ]),
    ).rejects.toThrow();
  } finally {
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
